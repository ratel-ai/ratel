import { type SQL, sql } from "drizzle-orm";
import { isAgentRunSpan } from "@/lib/ingest/otlp/agent-run-span";
import { SESSION_KEYS, USER_KEYS } from "@/lib/ingest/otlp/attr-resolve";
import { agentRunClientEventId, deriveAgentRuns } from "@/lib/ingest/otlp/derive-agent-runs";
import type { PersistSpansDeps } from "@/lib/ingest/otlp/ingest-spans";
import { settleRunSessions } from "@/lib/ingest/otlp/run-sessions";
import type { AttrMap, DecodedSpan } from "@/lib/ingest/otlp/types";
import { piiIngest } from "@/lib/ingest/pii/ingest";
import { traceEventsReader } from "@/lib/ingest/trace-events/clickhouse-write";
import { withoutSupersededOtlpEvents } from "@/lib/ingest/trace-events/consolidate";
import { deterministicEventId, type ParsedTraceEvent } from "@/lib/ingest/trace-events/parse";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import { AGENT_RUN_EVENT_TYPE } from "@/lib/ledger/constants";
import { analyzedTraceCondition, andAnalyzedTrace } from "@/lib/platform/analysis-filter";
import { clickHouseOnly } from "@/lib/platform/clickhouse/only";
import { writeClickHouse } from "@/lib/platform/clickhouse/write";
import type { getDb } from "@/lib/platform/db/client";
import { storableRow } from "@/lib/platform/storable";
import { enqueueBuildTraceTurnsJob } from "./queries";

/**
 * One-off backfill of the `agent_run` rows of one project (RTL-9). Ingest writes the row of each run
 * since the `toolRunInsights` switch was removed, so a run stored before that can have spans and no
 * row, and with no tool call it makes no turn.
 *
 * It walks the project's `otel_spans` in start order, finds the runs with no row and gives each
 * one's stored span to `deriveAgentRuns`, the derivation of ingest. Then it stores the rows and
 * settles their sessions as ingest does (`insertTraceEvents`, `settleRunSessions`).
 *
 * - Dry run by default: it counts and writes only with `apply`.
 * - Idempotent: the client event id is the span's own ids, so a run has one row.
 * - Nothing is metered: the rows go to the ledger only, and no usage counter reads them.
 * - The rows need no write to ClickHouse: it holds only the tool calls of `trace_events`, and the
 *   turn build writes the task list of each trace it changes (ADR-0025).
 * - It reads the walk's small columns of every span, `attributes` only of an `invoke_*` span with
 *   no row, and each write is a short transaction of one batch.
 *
 * `received_at` is the time of the write. The turn build reads the rows received after its cursor,
 * so an older time would never be read, and a later one would move the cursor past live rows. One
 * gap stays, the one each export has: a build that reads its page between the start and the commit
 * of a batch moves its cursor past it. So at the end, once the builds that could have done this are
 * over, each run that the cursor passed and that made no turn is dated again
 * ({@link redatePassedRuns}).
 *
 * What a stored span does not keep, and ingest had: a run that is marked as the outermost
 * invocation but whose operation is no `invoke_*`, the ask of a run that is not its trace's root or
 * whose ask was too large to keep, and the attributes that spans did not store at the time
 * (`span-rows.ts`). The run is then counted without that detail.
 */

type Db = ReturnType<typeof getDb>;
type Transaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface AgentRunBackfillOptions {
  projectId: string;
  /** Only runs that started at or after this. */
  since?: Date;
  /** Only runs that started before this. */
  until?: Date;
  /** Runs per transaction. */
  batchSize?: number;
  /** The wait after each batch and each page of the walk. */
  pauseMs?: number;
  /** Write the rows. Absent or false, a dry run: walk and count, write nothing. */
  apply?: boolean;
  onProgress?: (progress: AgentRunBackfillResult) => void;
}

export interface AgentRunBackfillDeps {
  redaction: NonNullable<PersistSpansDeps["redaction"]>;
  sleep: (ms: number) => Promise<void>;
}

/** The first and the last start of some runs. */
export interface RunPeriod {
  first: Date;
  last: Date;
}

export interface AgentRunBackfillResult {
  /** Spans of the walk. */
  spans: number;
  /** Runs among them. */
  runs: number;
  /** Runs that have their row. */
  present: number;
  presentPeriod: RunPeriod | null;
  /** Runs with no row that ingest would give one. */
  missing: number;
  missingPeriod: RunPeriod | null;
  /** Runs with no row, whose source sends its own facts: ingest gives them none. */
  replaced: number;
  /** Runs with no row, in a trace that the edition stored and did not analyze: ingest gives them none. */
  notAnalyzed: number;
  /** Rows written. */
  written: number;
  /** Receipt times of the first and the last batch, as Postgres text. */
  writtenPeriod: { first: string; last: string } | null;
  /** Runs that the turn build passed without a turn: in a dry run, found; else dated again. */
  redated: number;
  /** False when a build that started before the last write did not end in time: run it again. */
  buildsSettled: boolean;
  /** A turn build was queued, or one waits already, for the rows it did not read. */
  buildQueued: boolean;
}

export const AGENT_RUN_BACKFILL_BATCH_SIZE = 500;
export const AGENT_RUN_BACKFILL_PAUSE_MS = 100;
/** Spans per page of the walk. */
const WALK_PAGE_SIZE = 5_000;
/** How often, and how many times, the end of a running build is looked for: past its time budget. */
const BUILD_POLL_MS = 2_000;
const BUILD_POLLS = 300;
const MAX_REDATE_ROUNDS = 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DEFAULT_DEPS: AgentRunBackfillDeps = {
  redaction: piiIngest,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export async function backfillAgentRuns(
  db: Db,
  options: AgentRunBackfillOptions,
  overrides: Partial<AgentRunBackfillDeps> = {},
): Promise<AgentRunBackfillResult> {
  // It walks `otel_spans` and dates `trace_events` again in Postgres: with ClickHouse as their
  // only store (`telemetry.clickhouse.only`) there is nothing to walk, and nothing to date again.
  if (clickHouseOnly())
    throw new Error(
      "CLICKHOUSE_ONLY: the agent-run backfill walks the spans in Postgres; run it before the setting is on",
    );
  const deps = { ...DEFAULT_DEPS, ...overrides };
  const {
    projectId,
    apply = false,
    batchSize = AGENT_RUN_BACKFILL_BATCH_SIZE,
    pauseMs = AGENT_RUN_BACKFILL_PAUSE_MS,
    onProgress,
  } = options;

  const result = emptyResult();
  const pause = async () => {
    onProgress?.({ ...result });
    if (pauseMs > 0) await deps.sleep(pauseMs);
  };
  let after: SpanKey | null = null;
  for (;;) {
    const page = await walkPage(db, options, after);
    const last = page.at(-1);
    if (!last) break;
    after = last;
    result.spans += page.length;

    const invokes = page.filter((span) => span.invoke);
    const stored = await storedRuns(db, projectId, invokes);
    const present = invokes.filter((span) => stored.has(span.id));
    result.runs += present.length;
    result.present += present.length;
    result.presentPeriod = extended(result.presentPeriod, present.map(startOf));

    const unstored = invokes.filter((span) => !stored.has(span.id));
    for (let i = 0; i < unstored.length; i += batchSize) {
      const batch = unstored.slice(i, i + batchSize);
      const { runs, notAnalyzed } = await deriveRuns(db, projectId, batch, deps);
      const missing = await withoutSupersededOtlpEvents(projectId, runs, db);
      result.runs += runs.length + notAnalyzed;
      result.notAnalyzed += notAnalyzed;
      result.replaced += runs.length - missing.length;
      result.missing += missing.length;
      result.missingPeriod = extended(
        result.missingPeriod,
        missing.map((run) => run.occurredAt),
      );
      if (!apply || missing.length === 0) continue;
      const { written, receivedAt } = await writeRuns(db, projectId, missing);
      result.written += written;
      result.writtenPeriod = { first: result.writtenPeriod?.first ?? receivedAt, last: receivedAt };
      await pause();
    }
    if (page.length < WALK_PAGE_SIZE) break;
    await pause();
  }

  if (!apply) {
    result.redated = (await passedRuns(db, options)).length;
    return result;
  }
  await redatePassedRuns(db, options, result, deps);
  result.buildQueued = await queueBuild(db, projectId);
  return result;
}

/**
 * The script's arguments: `--project <id> [--apply] [--since <ISO time>] [--until <ISO time>]
 * [--batch-size <n>] [--pause-ms <n>]`. Without `--apply` it is a dry run. `--dry-run` is accepted
 * and changes nothing; with `--apply` it is an error, and so is an argument that is none of these.
 */
export function agentRunBackfillOptionsFromArgs(
  argv: readonly string[],
): AgentRunBackfillOptions & { apply: boolean; batchSize: number; pauseMs: number } {
  const values = new Map<string, string>();
  const switches = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i]!;
    if (name === "--apply" || name === "--dry-run") switches.add(name);
    else if (["--project", "--since", "--until", "--batch-size", "--pause-ms"].includes(name)) {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error(`${name} needs a value`);
      values.set(name, value);
    } else throw new Error(`${name} is not an argument of this script`);
  }
  const time = (name: string): Date | undefined => {
    const value = values.get(name);
    if (value === undefined) return undefined;
    const at = new Date(value);
    if (Number.isNaN(at.getTime())) throw new Error(`${name} needs an ISO time`);
    return at;
  };
  const integer = (name: string, absent: number, min: number): number => {
    const value = Number(values.get(name) ?? absent);
    if (!Number.isSafeInteger(value) || value < min)
      throw new Error(`${name} needs an integer of at least ${min}`);
    return value;
  };
  if (switches.size > 1) throw new Error("--apply and --dry-run cannot go together");
  const projectId = values.get("--project");
  if (!projectId || !UUID.test(projectId)) throw new Error("--project needs a project id");
  const since = time("--since");
  const until = time("--until");
  return {
    projectId,
    apply: switches.has("--apply"),
    batchSize: integer("--batch-size", AGENT_RUN_BACKFILL_BATCH_SIZE, 1),
    pauseMs: integer("--pause-ms", AGENT_RUN_BACKFILL_PAUSE_MS, 0),
    ...(since ? { since } : {}),
    ...(until ? { until } : {}),
  };
}

function emptyResult(): AgentRunBackfillResult {
  return {
    spans: 0,
    runs: 0,
    present: 0,
    presentPeriod: null,
    missing: 0,
    missingPeriod: null,
    replaced: 0,
    notAnalyzed: 0,
    written: 0,
    writtenPeriod: null,
    redated: 0,
    buildsSettled: true,
    buildQueued: false,
  };
}

// --- the walk --------------------------------------------------------------------

/** Keyset position of the walk: `started_at` as Postgres text (microseconds). */
interface SpanKey {
  started_at: string;
  trace_id: string;
  span_id: string;
}

interface WalkedSpan extends SpanKey {
  id: string;
  started_ms: number;
  /** An `invoke_*` operation: a run, or a part of one. */
  invoke: boolean;
}

const startOf = (span: WalkedSpan) => new Date(span.started_ms);

/**
 * The next spans of the project in start order, on `otel_spans_project_started_trace_idx`. The page
 * counts spans and not runs, so that each query reads a bounded part of the table. Start order also
 * gives the rows of one session receipt times in the order of the conversation.
 */
async function walkPage(
  db: Pick<Db, "execute">,
  { projectId, since, until }: AgentRunBackfillOptions,
  after: SpanKey | null,
): Promise<WalkedSpan[]> {
  return rowsOf<WalkedSpan>(
    await db.execute(sql`
      select id, started_at::text as started_at, trace_id, span_id, ${epochMs(sql`started_at`)} as started_ms,
        coalesce(starts_with(operation_name, 'invoke_'), false) as invoke
      from otel_spans
      where project_id = ${projectId}::uuid
        ${since ? sql`and started_at >= ${since.toISOString()}::timestamptz` : sql``}
        ${until ? sql`and started_at < ${until.toISOString()}::timestamptz` : sql``}
        ${
          after
            ? sql`and (started_at, trace_id, span_id) > (${after.started_at}::timestamptz, ${after.trace_id}::text, ${after.span_id}::text)`
            : sql``
        }
      order by otel_spans.started_at, trace_id, span_id
      limit ${WALK_PAGE_SIZE}`),
  );
}

/** The ids of these spans whose run has its row. */
async function storedRuns(
  db: Pick<Db, "execute">,
  projectId: string,
  spans: readonly WalkedSpan[],
): Promise<Set<string>> {
  if (spans.length === 0) return new Set();
  const spanOfRow = new Map(
    spans.map((span) => [
      deterministicEventId(
        projectId,
        agentRunClientEventId({ traceId: span.trace_id, spanId: span.span_id }),
      ),
      span.id,
    ]),
  );
  const rows = rowsOf<{ id: string }>(
    await db.execute(
      sql`select id from trace_events where project_id = ${projectId}::uuid and id in ${uuids([...spanOfRow.keys()])}`,
    ),
  );
  return new Set(rows.flatMap((row) => spanOfRow.get(row.id) ?? []));
}

// --- the rows --------------------------------------------------------------------

interface StoredSpanRow {
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  name: string;
  kind: number;
  status_code: number;
  service_name: string | null;
  started_ms: number;
  duration_ms: number;
  received_ms: number;
  session_id: string | null;
  session_key_rank: number | null;
  end_user_id: string | null;
  attributes: AttrMap;
  analyzed: boolean;
}

/**
 * The `agent_run` rows of the runs among these spans, in start order. A trace that the edition did
 * not analyze has none, as at ingest. The stored attributes are redacted again when the project
 * redacts: it can have turned that on after the span was stored.
 */
async function deriveRuns(
  db: Pick<Db, "execute">,
  projectId: string,
  spans: readonly WalkedSpan[],
  { redaction }: Pick<AgentRunBackfillDeps, "redaction">,
): Promise<{ runs: ParsedTraceEvent[]; notAnalyzed: number }> {
  // Named with its table: the edition's condition reads other tables with a trace id.
  const analyzed = await analyzedTraceCondition(projectId, sql`otel_spans.trace_id`);
  const rows = rowsOf<StoredSpanRow>(
    await db.execute(sql`
      select trace_id, span_id, parent_span_id, name, kind, status_code, service_name,
        ${epochMs(sql`started_at`)} as started_ms, duration_ms, ${epochMs(sql`received_at`)} as received_ms,
        session_id, session_key_rank, end_user_id, attributes, ${analyzed ?? sql`true`} as analyzed
      from otel_spans
      where project_id = ${projectId}::uuid and id in ${uuids(spans.map((span) => span.id))}
      order by otel_spans.started_at, trace_id, span_id`),
  );
  const found = rows
    .map((row) => ({ row, span: toDecodedSpan(row) }))
    .filter(({ span }) => isAgentRunSpan(span));
  const runs = found.filter(({ row }) => row.analyzed);
  if (runs.length > 0 && (await redaction.enabled(projectId)))
    await redaction.spans(
      projectId,
      runs.map(({ span }) => span),
    );
  return {
    runs: runs.flatMap(({ row, span }) => {
      const sessionKeys = putStoredIds(span, row);
      // A prompt cut in the middle of an emoji: Postgres refuses half of one, and the batch with it.
      return deriveAgentRuns([span], new Date(row.received_ms), sessionKeys).map(storableRow);
    }),
    notAnalyzed: found.length - runs.length,
  };
}

/** A stored row as the span ingest saw, as far as the row keeps it. */
function toDecodedSpan(row: StoredSpanRow): DecodedSpan {
  return {
    traceId: row.trace_id,
    spanId: row.span_id,
    parentSpanId: row.parent_span_id,
    name: row.name,
    kind: row.kind,
    startUnixMs: row.started_ms,
    endUnixMs: row.started_ms + row.duration_ms,
    attributes: { ...row.attributes },
    events: [],
    statusCode: row.status_code,
    resourceAttributes: row.service_name ? { "service.name": row.service_name } : {},
    scopeName: null,
  };
}

/**
 * Puts the session and the end user that ingest found for the span, up its ancestors and its
 * resource, on the span itself, under the keys that are read first. A session that a key of the
 * project's own mapping gave keeps its place in the mapping: returns the session keys to read it
 * with. The stored answer counts, not today's mapping: a mapping applies to the traces that arrive
 * after it (ADR-0026).
 */
function putStoredIds(span: DecodedSpan, row: StoredSpanRow): readonly string[] {
  if (row.end_user_id !== null) span.attributes[USER_KEYS[0]] = row.end_user_id;
  if (row.session_id === null) return [];
  if (row.session_key_rank === null) {
    span.attributes[SESSION_KEYS[0]] = row.session_id;
    return [];
  }
  const keys = Array.from({ length: row.session_key_rank + 1 }, (_, i) => `backfill.session.${i}`);
  span.attributes[keys.at(-1)!] = row.session_id;
  return keys;
}

/**
 * Stores one batch in one transaction: the rows, and the session of each run whose own span does
 * not have the last word. So the build sees each row one time, with its session.
 */
async function writeRuns(
  db: Db,
  projectId: string,
  runs: ParsedTraceEvent[],
): Promise<{ written: number; receivedAt: string }> {
  const traceIds = [...new Set(runs.flatMap((run) => run.traceId ?? []))];
  return db.transaction(async (tx: Transaction) => {
    const { accepted } = await insertTraceEvents(projectId, runs, tx);
    // `mapped` also settles a run whose trace has a session of a mapping that is gone today.
    await settleRunSessions(projectId, { traceIds, mapped: true }, tx);
    const [now] = rowsOf<{ at: string }>(await tx.execute(sql`select now()::text as at`));
    return { written: accepted, receivedAt: now!.at };
  });
}

// --- the turn build --------------------------------------------------------------

/**
 * Dates again each run that the build passed without reading it, until there is none. A build that
 * is running can still hold a page it read before the last write, so it looks only after the builds
 * that started before that write are over.
 */
async function redatePassedRuns(
  db: Db,
  options: AgentRunBackfillOptions,
  result: AgentRunBackfillResult,
  deps: Pick<AgentRunBackfillDeps, "sleep">,
): Promise<void> {
  for (let round = 0; round < MAX_REDATE_ROUNDS; round += 1) {
    if (!(await buildsEnded(db, options.projectId, deps))) break;
    const passed = await passedRuns(db, options);
    if (passed.length === 0) return;
    for (let i = 0; i < passed.length; i += AGENT_RUN_BACKFILL_BATCH_SIZE) {
      const ids = passed.slice(i, i + AGENT_RUN_BACKFILL_BATCH_SIZE);
      // clickhouse-only: backfillAgentRuns, the only caller, refuses to run with the setting on.
      const [last] = rowsOf<{ at: string }>(
        await db.execute(
          sql`update trace_events set received_at = now() where project_id = ${options.projectId}::uuid and id in ${uuids(ids)} returning received_at::text as at`,
        ),
      );
      // The new receipt time, to ClickHouse (ADR-0025). A run is no search and no tool call.
      await writeClickHouse(
        db,
        traceEventsReader,
        ids.map((id) => ({ projectId: options.projectId, key: id })),
      );
      if (last && result.writtenPeriod) result.writtenPeriod.last = last.at;
    }
    result.redated += passed.length;
  }
  result.buildsSettled = false;
}

/** Waits until no build that started before now runs. False when one still runs after the last look. */
async function buildsEnded(
  db: Pick<Db, "execute">,
  projectId: string,
  { sleep }: Pick<AgentRunBackfillDeps, "sleep">,
): Promise<boolean> {
  const running = rowsOf<{ id: string }>(
    await db.execute(sql`select id from jobs
      where project_id = ${projectId}::uuid and kind = 'build_trace_turns' and status = 'running'`),
  ).map((job) => job.id);
  for (let poll = 0; running.length > 0; poll += 1) {
    const left = rowsOf<{ id: string }>(
      await db.execute(
        sql`select id from jobs where id in ${uuids(running)} and status = 'running'`,
      ),
    );
    if (left.length === 0) return true;
    if (poll === BUILD_POLLS) return false;
    await sleep(BUILD_POLL_MS);
  }
  return true;
}

/**
 * The runs behind the build cursor whose trace has no turn with a run. A trace with two runs makes
 * one turn, with the run that started first, so the other run is not passed.
 */
async function passedRuns(
  db: Pick<Db, "execute">,
  { projectId, since, until }: AgentRunBackfillOptions,
): Promise<string[]> {
  const at = sql`coalesce(e.occurred_at, e.received_at)`;
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      select e.id from trace_events e
      where e.project_id = ${projectId}::uuid and e.type = ${AGENT_RUN_EVENT_TYPE}
        and e.ingest_source = 'otlp'
        and e.received_at <= (select trace_turns_built_through from projects where id = ${projectId}::uuid)
        ${since ? sql`and ${at} >= ${since.toISOString()}::timestamptz` : sql``}
        ${until ? sql`and ${at} < ${until.toISOString()}::timestamptz` : sql``}
        ${await andAnalyzedTrace(projectId, sql`e.trace_id`)}
        and not exists (
          select 1 from trace_turns t
          join trace_turn_steps s on s.turn_id = t.id and s.kind = 'agent'
          where t.project_id = e.project_id and t.turn_key = 'otlp:' || e.trace_id)
      order by e.received_at, ${at}, e.id`),
  );
  return rows.map((row) => row.id);
}

/**
 * Queues a build when the cursor has runs in front of it, so that a project with no live traffic
 * builds the rows now and not at the next round of the drain's safety net
 * (`listProjectsDueTraceTurnBuild`).
 */
async function queueBuild(db: Db, projectId: string): Promise<boolean> {
  const [row] = rowsOf<{ unbuilt: boolean }>(
    await db.execute(sql`select exists (
      select 1 from trace_events e join projects p on p.id = e.project_id
      where e.project_id = ${projectId}::uuid and e.type = ${AGENT_RUN_EVENT_TYPE}
        and e.received_at > coalesce(p.trace_turns_built_through, '-infinity')) as unbuilt`),
  );
  if (!row?.unbuilt) return false;
  await enqueueBuildTraceTurnsJob(projectId, db);
  return true;
}

// --- helpers ---------------------------------------------------------------------

function extended(period: RunPeriod | null, times: readonly Date[]): RunPeriod | null {
  let next = period;
  for (const at of times) {
    next = {
      first: next && next.first < at ? next.first : at,
      last: next && next.last > at ? next.last : at,
    };
  }
  return next;
}

/** A timestamp in epoch milliseconds, the clock of a decoded span. */
function epochMs(column: SQL): SQL {
  return sql`(extract(epoch from ${column}) * 1000)::float8`;
}

/** A list of uuids as one parameter, however many. */
function uuids(ids: readonly string[]): SQL {
  return sql`(select v::uuid from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) as v)`;
}

function rowsOf<T>(result: unknown): T[] {
  return (result as { rows: T[] }).rows;
}
