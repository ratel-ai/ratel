import type { ClickHouseClient } from "@clickhouse/client";
import { and, eq, inArray, isNotNull, isNull, or, type SQL, sql } from "drizzle-orm";
import { loadPriceBook } from "@/lib/ingest/model-pricing/price-book";
import { projectModelPrices } from "@/lib/ingest/model-pricing/schema";
import { loadPriceOverrides } from "@/lib/ingest/model-pricing/store";
import { modelCallsReader } from "@/lib/ingest/otlp/clickhouse-write";
import { plausibleCostUsd } from "@/lib/ingest/otlp/emitter-cost";
import { eventMetrics, events } from "@/lib/ingest/otlp/schema";
import { CLAUDE_MODEL_ALIASES, costFor, type PriceBook, resolvePrice } from "@/lib/ingest/pricing";
import { onlyClient } from "@/lib/platform/clickhouse/only";
import { type ChSql, ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { withClickHouseWrites, writeClickHouse } from "@/lib/platform/clickhouse/write";
import type { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";
import {
  type Correction,
  FIRST_CHUNK,
  type StagedTrace,
  stagedKey,
  stageTraces,
  withClickHouseStage,
} from "@/lib/synthesis/traces/clickhouse-stage";
import { recomputeTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import { eventCalls, type PricedRow, spanCalls } from "./calls";

/**
 * Re-price stored model calls (RC-482). Ingest prices a call once, with the
 * prices of that moment, and stores the cost on the span (`spans` in ClickHouse),
 * `events` and `event_metrics`. A price added later (to the built-in table or as the
 * project's own) reaches stored rows only through here:
 *
 * - {@link repriceProjectModel}: after a project's price of a model changed,
 *   restate the rows that price key prices in the project.
 * - {@link repriceUnpriced}: give a cost to every row stored without one whose
 *   model has a price now (`scripts/backfill-costs.ts`).
 * - {@link repriceStored}: restate every row stored with a cost at the prices
 *   of the table now, after a price correction (`scripts/backfill-costs.ts --reprice`).
 *
 * Costs are computed exactly as ingest does: `costFor` with the project's
 * price book and the time of the call (a built-in price can have earlier prices,
 * each with its last day), then the emitter's own cost for a call the book has no price
 * for (AOBS-3). A row is written only when its cost changes at the stored
 * `numeric(12,6)` precision, or when an event's `event_metrics` cost differs
 * from it, so a re-run writes nothing, and a run that stopped goes on with the
 * rest. Rows are read one project at a time, in the order of the `spans` table
 * (`calls.ts`), and written a page at a time: each page's `events` and
 * `event_metrics` writes are one transaction. Each page of spans restates the
 * trace summaries of its traces in the same transaction, since the summary
 * sweep only follows newly received spans.
 *
 * A corrected cost is not a new event. The summary keeps its `updated_at`, so no
 * alert, scorer or repository link takes an old trace for a new one, and every
 * other write of the same rows wins over a re-price (`withClickHouseStage`).
 *
 * The readings that stored a cost keep it: see "Stored costs" in `synthesis/README.md`.
 */

export type RepriceDb = Pick<ReturnType<typeof getDb>, "select" | "execute" | "transaction">;

export interface RepriceResult {
  /** Spans whose cost changed. */
  spans: number;
  /** `events` rows (and their `event_metrics`) whose cost changed. */
  events: number;
}

export interface RepriceOptions {
  log?: { info: (line: string) => void };
}

/** What {@link repriceStored} changes (or would change) for one organization, model and table. */
export interface CostChange {
  organizationId: string;
  organizationSlug: string;
  model: string;
  table: "spans" | "events";
  /** Rows whose cost changes. */
  rows: number;
  /** Of those, rows whose model has no price now: their cost becomes null. */
  unpricedNow: number;
  /** The stored cost of those rows, in USD. */
  oldUsd: number;
  /** Their cost at the prices of the table now, each at its own day, in USD (an unpriced row counts 0). */
  newUsd: number;
}

export interface RepriceCallsOptions extends RepriceOptions {
  /** The stored calls with no cost, or those that have one. */
  calls: "unpriced" | "priced";
  projectId?: string;
  excludeOrganizationIds?: readonly string[];
  /** Write nothing: the result says what would change. */
  dryRun?: boolean;
  /** A call with a cost whose model has no price now keeps it. */
  keepUnpriced?: boolean;
}

/** The calls written in one transaction, and those left of the last trace. */
const PAGE = 1_000;
/** How often a summary that another writer wrote meanwhile is recomputed. */
const SETTLE_TRIES = 3;

/**
 * Restate the rows of one project that the price key `model` prices: `model`, its
 * dated ids, its aliases, and the names of a gateway or of Amazon Bedrock that hold it, unless
 * another key prices them (saving `gpt-4o` never touches `gpt-4o-mini`).
 * `version` is the saved row's `updated_at`, null after a reset.
 *
 * Each page is priced and written under one lock per PROJECT, with the
 * project's price book read again under the lock: two runs for related keys
 * (`gpt-4o` and `gpt-4o-2024-08-06`) take turns, and each sees the other's
 * saved price, so neither writes the rows the other key prices. When a newer
 * save of `model` replaced this one, the run stops (`stale`) and leaves the
 * rows to the newer save's re-price.
 */
export async function repriceProjectModel(
  projectId: string,
  model: string,
  version: Date | null,
  db: RepriceDb,
  {
    log,
    beforeWrite,
  }: RepriceOptions & {
    /** Runs between reading a page and writing it: tests use it to land a concurrent save. */
    beforeWrite?: () => Promise<void>;
  } = {},
): Promise<RepriceResult & { stale: boolean }> {
  const write: PageWriter = async (rows, apply) => {
    await beforeWrite?.();
    return withClickHouseWrites(db, () =>
      db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`model-pricing:${projectId}`}, 0))`,
        );
        const [saved] = await tx
          .select({ updatedAt: projectModelPrices.updatedAt })
          .from(projectModelPrices)
          .where(
            and(eq(projectModelPrices.projectId, projectId), eq(projectModelPrices.model, model)),
          );
        if ((saved?.updatedAt.getTime() ?? null) !== (version?.getTime() ?? null)) return STALE;
        const overrides = await loadPriceOverrides(projectId, tx);
        const book = { overrides };
        // The rows a price of `model` prices, also after a reset, when no such price is left.
        const withPrice = { overrides: { [model]: { input: 0, output: 0 }, ...overrides } };
        const priced = rows.filter((row) => resolvePrice(row.model, withPrice)?.key === model);
        const updates = await changedCosts(priced, async () => book);
        if (updates.length > 0) await apply(tx, updates);
        return updates.length;
      }),
    );
  };
  const names = namesOf(model);
  const spans = await repriceSpans(
    db,
    [projectId],
    ch`multiSearchAny(lowerUTF8(model), ${names})`,
    write,
    log,
  );
  if (spans === STALE) return { spans: 0, events: 0, stale: true };
  const repricedEvents = await repriceEvents(
    db,
    [projectId],
    holdsOneOf(events.model, names),
    write,
    log,
  );
  if (repricedEvents === STALE) return { spans, events: 0, stale: true };
  return { spans, events: repricedEvents, stale: false };
}

/**
 * Give a cost to stored calls that have none, in one project or in all of
 * them, wherever the model has a price now in the project's price book.
 * Calls of a model still without a price stay null.
 */
export async function repriceUnpriced(
  db: RepriceDb,
  options: Omit<RepriceCallsOptions, "calls" | "keepUnpriced"> = {},
): Promise<RepriceResult> {
  const { spans, events: repriced } = await repriceCalls(db, { ...options, calls: "unpriced" });
  return { spans, events: repriced };
}

/**
 * Restate every stored call that has a cost at the prices of the table now,
 * each at the day of the call, in one
 * project or in all of them, less the excluded organizations. A call whose
 * model has no price now loses its cost, unless `keepUnpriced`.
 */
export async function repriceStored(
  db: RepriceDb,
  options: Omit<RepriceCallsOptions, "calls"> = {},
): Promise<RepriceResult & { changes: CostChange[] }> {
  return repriceCalls(db, { ...options, calls: "priced" });
}

/**
 * {@link repriceUnpriced} or {@link repriceStored}, with what changes by organization, model and
 * table. With `dryRun` nothing is written: the result says what would change. An
 * excluded id that names no organization fails the run before it reads a row.
 */
export async function repriceCalls(
  db: RepriceDb,
  {
    calls,
    projectId,
    excludeOrganizationIds = [],
    dryRun = false,
    keepUnpriced = false,
    log,
  }: RepriceCallsOptions,
): Promise<RepriceResult & { changes: CostChange[] }> {
  await assertOrganizationsExist(db, excludeOrganizationIds);
  const prices = projectPrices(db);
  const owners = await projectOwners(db);
  const excluded = new Set(excludeOrganizationIds);
  const scope = (projectId ? [projectId] : [...owners.keys()].sort()).filter(
    (id) => !excluded.has(owners.get(id)?.id ?? ""),
  );
  const totals = new Map<string, CostChange>();
  const writer =
    (table: CostChange["table"]): PageWriter =>
    async (rows, apply) => {
      const updates = await changedCosts(rows, prices, { keepUnpriced });
      const byId = new Map(rows.map((row) => [row.id, row]));
      for (const update of updates) tally(totals, owners, table, byId.get(update.id)!, update.cost);
      if (updates.length > 0 && !dryRun)
        await withClickHouseWrites(db, () => db.transaction((tx) => apply(tx, updates)));
      return updates.length;
    };
  const priced = calls === "priced";
  const spans = await repriceSpans(
    db,
    scope,
    priced ? ch`cost_usd IS NOT NULL` : ch`cost_usd IS NULL`,
    writer("spans"),
    log,
  );
  const repricedEvents = await repriceEvents(
    db,
    scope,
    priced ? isNotNull(events.costUsd) : isNull(events.costUsd),
    writer("events"),
    log,
  );
  const changes = [...totals.values()]
    .map((change) => ({ ...change, oldUsd: round(change.oldUsd), newUsd: round(change.newUsd) }))
    .sort(
      (a, b) =>
        a.organizationSlug.localeCompare(b.organizationSlug) ||
        a.model.localeCompare(b.model) ||
        a.table.localeCompare(b.table),
    );
  return {
    spans: spans === STALE ? 0 : spans,
    events: repricedEvents === STALE ? 0 : repricedEvents,
    changes,
  };
}

type PricesFor = (projectId: string) => Promise<PriceBook>;
type Owner = { id: string; slug: string };
type Executor = Pick<RepriceDb, "execute">;
type CostUpdate = { id: string; cost: string | null };
/**
 * Prices one page and writes the rows whose cost changed with `apply`.
 * Returns how many it wrote, or `STALE` when the page must not be written.
 */
type PageWriter = (
  rows: readonly PricedRow[],
  apply: (db: Executor, updates: readonly CostUpdate[]) => Promise<void>,
) => Promise<number | typeof STALE>;

const STALE = Symbol("stale");

/** The spans of `where` (on ClickHouse's `spans`) with usage, a page at a time, priced on a stage. */
async function repriceSpans(
  db: RepriceDb,
  projectIds: readonly string[],
  where: ChSql,
  write: PageWriter,
  log?: RepriceOptions["log"],
): Promise<number | typeof STALE> {
  const progress = progressOf("spans", projectIds.length, log);
  const client = await onlyClient();
  const correction: Correction = { summaries: new Map(), chunk: FIRST_CHUNK };
  for (const [index, projectId] of projectIds.entries()) {
    for await (const batch of spanCalls(client, projectId, where)) {
      for (const rows of pagesOf(batch)) {
        const byId = new Map(rows.map((row) => [row.id, row]));
        const traces = new Map<string, StagedTrace>();
        correction.summaries.clear();
        const written = await write(rows, (tx, updates) =>
          // The update runs on a stage of the page's traces, which writes the changed spans and
          // summaries to ClickHouse (`clickhouse-stage.ts`).
          withClickHouseStage(
            tx,
            async () => {
              for (const { id } of updates) {
                const { traceId, days } = byId.get(id)!;
                traces.set(traceId, { projectId, traceId, days });
              }
              await stageTraces([...traces.values()]);
              await tx.execute(sql`
                update otel_spans as t set cost_usd = v.cost::numeric
                from (values ${valuesList(updates)}) as v(id, cost)
                where t.id = v.id::uuid`);
              await recomputeTraceSummaries(tx, [...traces.values()], { keepUpdatedAt: true });
            },
            { correction },
          ),
        );
        if (written === STALE) return STALE;
        await settleSummaries(db, client, projectId, traces, correction);
        progress.changed += written;
      }
      progress.read(index, batch.length);
    }
  }
  return progress.changed;
}

/**
 * Recomputes the summaries of a page that another writer wrote since the page read them. That row
 * is newer, so it stays, but its cost can be the sum of the old costs. A recompute adds the new
 * ones and keeps the rest of it. It looks at each trace of the page, also at one whose summary was
 * right: a run that stopped can have written the summary and not the spans.
 */
async function settleSummaries(
  db: RepriceDb,
  client: ClickHouseClient,
  projectId: string,
  traces: ReadonlyMap<string, StagedTrace>,
  correction: Correction,
): Promise<void> {
  const { summaries } = correction;
  for (let attempt = 0; attempt < SETTLE_TRIES && summaries.size > 0; attempt += 1) {
    const stored = await chRows<{ traceId: string; version: number }>(
      client,
      ch`SELECT trace_id AS traceId, version FROM traces FINAL
        WHERE project_id = ${projectId} AND trace_id IN ${[...traces.keys()]}`,
    );
    const lost = stored.flatMap(({ traceId, version }) => {
      const mine = summaries.get(stagedKey("traces", projectId, traceId));
      return mine !== undefined && Number(version) !== mine ? [traces.get(traceId)!] : [];
    });
    if (lost.length === 0) return;
    summaries.clear();
    await withClickHouseWrites(db, () =>
      db.transaction((tx) =>
        withClickHouseStage(
          tx,
          async () => {
            await stageTraces(lost);
            await recomputeTraceSummaries(tx, lost, { keepUpdatedAt: true });
          },
          { correction },
        ),
      ),
    );
  }
}

async function repriceEvents(
  db: RepriceDb,
  projectIds: readonly string[],
  where: SQL | undefined,
  write: PageWriter,
  log?: RepriceOptions["log"],
): Promise<number | typeof STALE> {
  const progress = progressOf("events", projectIds.length, log);
  const client = await onlyClient();
  for (const [index, projectId] of projectIds.entries()) {
    for await (const batch of eventCalls(client, db, projectId, where)) {
      for (const rows of pagesOf(batch)) {
        const written = await write(rows, async (tx, updates) => {
          const repriced = await tx.execute(sql`
            update ${events} as t set cost_usd = v.cost::numeric
            from (values ${valuesList(updates)}) as v(id, cost)
            where t.id = v.id::uuid
            returning t.id, t.project_id`);
          await writeClickHouse(
            tx,
            modelCallsReader,
            (repriced as unknown as { rows: Array<{ id: string; project_id: string }> }).rows.map(
              (row) => ({ projectId: row.project_id, key: row.id }),
            ),
          );
          await tx.execute(sql`
            update ${eventMetrics} as t set cost_usd = v.cost::numeric
            from (values ${valuesList(updates)}) as v(id, cost)
            where t.event_id = v.id::uuid`);
        });
        if (written === STALE) return STALE;
        progress.changed += written;
      }
      progress.read(index, batch.length);
    }
  }
  return progress.changed;
}

/**
 * A batch in pages of {@link PAGE} calls, less at the end. The calls of one trace stay on one page,
 * so a long trace is not staged again for each {@link PAGE} of its calls.
 */
function* pagesOf<T extends PricedRow>(batch: readonly T[]): Generator<T[]> {
  for (let from = 0, to = 0; from < batch.length; from = to) {
    to = Math.min(from + PAGE, batch.length);
    while (to < batch.length && batch[to]?.traceId && batch[to]?.traceId === batch[to - 1]?.traceId)
      to += 1;
    yield batch.slice(from, to);
  }
}

/** The progress lines of a run over `projects` projects: counts only. */
function progressOf(table: CostChange["table"], projects: number, log?: RepriceOptions["log"]) {
  let calls = 0;
  return {
    changed: 0,
    read(project: number, count: number) {
      calls += count;
      log?.info(
        `… ${table}: project ${project + 1} of ${projects}, ${calls} calls read, ${this.changed} with a new cost`,
      );
    },
  };
}

/**
 * The rows whose cost, priced now, differs from the stored one at
 * `numeric(12,6)` precision, or from the stored `event_metrics` one: a run
 * cut short between the two writes left them apart. With `keepUnpriced`, a call
 * that has no price now is at its stored cost.
 */
async function changedCosts(
  rows: readonly PricedRow[],
  prices: PricesFor,
  { keepUnpriced = false }: { keepUnpriced?: boolean } = {},
): Promise<CostUpdate[]> {
  const out: CostUpdate[] = [];
  for (const row of rows) {
    const written = row.written === null ? null : Number(row.written);
    const book = await prices(row.projectId);
    const cost =
      costFor(
        row.model,
        {
          input_tokens: row.inputTokens,
          output_tokens: row.outputTokens,
          cached_tokens: row.cachedTokens,
          cache_write_tokens: Number.isFinite(written) ? written : null,
        },
        book,
        row.at,
        // As ingest: a call the book has no price for keeps the emitter's own cost.
      ) ?? storedEmitterCost(row.emitterCosts);
    const stored = atPrecision(row.costUsd);
    const next = cost === null ? (keepUnpriced ? stored : null) : cost.toFixed(6);
    const metric = row.metricCostUsd === undefined ? stored : atPrecision(row.metricCostUsd);
    if (next === stored && next === metric) continue;
    out.push({ id: row.id, cost: next });
  }
  return out;
}

/** As ingest's `emitterCostUsd`: the first key that holds a plausible amount. */
function storedEmitterCost(values: PricedRow["emitterCosts"]): number | null {
  for (const value of values ?? []) {
    const cost = value === null || value.trim() === "" ? null : plausibleCostUsd(Number(value));
    if (cost !== null) return cost;
  }
  return null;
}

function atPrecision(cost: string | null): string | null {
  return cost === null ? null : Number(cost).toFixed(6);
}

/**
 * Fails, naming them, when an id names no organization. Owned (ADR-0004): organizations are the
 * edition's, so an id is known when a project names it.
 */
async function assertOrganizationsExist(db: RepriceDb, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  // As text: an id that is not a uuid is unknown, not a query error.
  const found = await db
    .select({ id: sql<string>`${projects.organizationId}::text` })
    .from(projects)
    .where(inArray(sql`${projects.organizationId}::text`, [...ids]));
  const known = new Set(found.map((row) => row.id));
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length > 0)
    throw new Error(`--exclude-organization names no organization: ${unknown.join(", ")}`);
}

/** Each project's price book, read once per run. */
function projectPrices(db: RepriceDb): PricesFor {
  const cache = new Map<string, Promise<PriceBook>>();
  return (projectId) => {
    let prices = cache.get(projectId);
    if (!prices) {
      prices = loadPriceBook(projectId, db);
      cache.set(projectId, prices);
    }
    return prices;
  };
}

/**
 * Each project's organization, read once per run. Owned (ADR-0004): organizations are the
 * edition's, so the owner is the project's organization id, which also stands for its slug.
 */
async function projectOwners(db: RepriceDb): Promise<Map<string, Owner>> {
  const rows = await db
    .select({ projectId: projects.id, id: projects.organizationId })
    .from(projects);
  return new Map(rows.map((row) => [row.projectId, { id: row.id, slug: row.id }]));
}

/** Add one changed row to its organization, model and table. */
function tally(
  totals: Map<string, CostChange>,
  owners: Map<string, Owner>,
  table: CostChange["table"],
  row: PricedRow,
  next: string | null,
): void {
  const owner = owners.get(row.projectId) ?? { id: "unknown", slug: "unknown" };
  const model = row.model ?? "";
  const key = `${owner.id}\u0000${model}\u0000${table}`;
  const change = totals.get(key) ?? {
    organizationId: owner.id,
    organizationSlug: owner.slug,
    model,
    table,
    rows: 0,
    unpricedNow: 0,
    oldUsd: 0,
    newUsd: 0,
  };
  change.rows += 1;
  if (next === null && row.costUsd !== null) change.unpricedNow += 1;
  change.oldUsd += Number(row.costUsd ?? 0);
  change.newUsd += Number(next ?? 0);
  totals.set(key, change);
}

function round(usd: number): number {
  return Math.round(usd * 1_000_000) / 1_000_000;
}

/**
 * A cheap first cut of the calls that the price of `model` can price: their name holds one of these,
 * in lower case. The exact rule runs in code.
 */
function namesOf(model: string): string[] {
  const aliases = Object.keys(CLAUDE_MODEL_ALIASES).filter(
    (alias) => CLAUDE_MODEL_ALIASES[alias] === model,
  );
  return [model.toLowerCase(), ...aliases];
}

function holdsOneOf(column: typeof events.model, names: readonly string[]): SQL | undefined {
  return or(...names.map((name) => sql`strpos(lower(${column}), ${name}) > 0`));
}

function valuesList(updates: readonly CostUpdate[]): SQL {
  return sql.join(
    updates.map((update) => sql`(${update.id}, ${update.cost})`),
    sql`, `,
  );
}
