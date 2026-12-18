import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { loadPriceBook } from "@/lib/ingest/model-pricing/price-book";
import type { PriceBook } from "@/lib/ingest/pricing";
import { traceTurns } from "@/lib/ledger/schema";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { TRACE_EVENTS } from "@/lib/readings/trace-event-reads";
import {
  assignModelCalls,
  LINK_CHAIN_MAX_MS,
  type LinkTurn,
  linkedFactOf,
} from "@/lib/readings/trace-signals/signals/linked-runs";
import {
  linkSpanOf,
  loadRunTraces,
  MAX_LINK_ROWS,
  readLinkCandidates,
} from "@/lib/readings/trace-signals/signals/linked-runs-query";
import { OTLP_MODEL_CALL_TYPE } from "@/lib/readings/trace-signals/signals/otel-facts";

/**
 * What each turn's model calls cost, how many tokens they used (input and
 * output), and whether every call had a price. One source per turn, so a call
 * never counts twice:
 *
 * - An SDK run (runtime lane) that links OpenTelemetry model calls
 *   (`signals/linked-runs.ts`) takes those calls, priced with the project's
 *   price book: the same cost its Traces page shows.
 * - Every other turn takes the Postgres `events` rows of its traces (its steps'
 *   traces, or an OpenTelemetry turn's own trace), with the cost they were
 *   stored with. A trace whose calls an SDK run linked is left out here, and a
 *   trace two of the turns share is split evenly between them.
 *
 * `priced` is false when one call had no price (the cost is then a partial
 * sum), or when the linked-call read was cut at `maxLinkRows`.
 */

export interface TurnCost {
  /** Summed over the priced calls; null when no call had a price. */
  costUsd: number | null;
  tokens: number;
  /** Every call had a price and none was cut. */
  priced: boolean;
  source: "linked" | "events";
}

export type TurnCostDb = Pick<ReturnType<typeof getDb>, "select" | "execute">;

const ID_CHUNK = 500;
/** Sessions whose SDK runs one linked-call read covers. */
const SESSION_CHUNK = 200;

function chunks<T>(items: readonly T[], size: number = ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

interface Head {
  id: string;
  sessionId: string;
  lane: string;
  turnSource: string;
  turnKey: string;
  startedAt: Date;
  endedAt: Date;
}

async function loadHeads(projectId: string, turnIds: readonly string[], db: TurnCostDb) {
  const out: Head[] = [];
  for (const ids of chunks([...new Set(turnIds)])) {
    out.push(
      ...(await db
        .select({
          id: traceTurns.id,
          sessionId: traceTurns.sessionId,
          lane: traceTurns.lane,
          turnSource: traceTurns.turnSource,
          turnKey: traceTurns.turnKey,
          startedAt: traceTurns.startedAt,
          endedAt: traceTurns.endedAt,
        })
        .from(traceTurns)
        .where(and(eq(traceTurns.projectId, projectId), inArray(traceTurns.id, ids)))),
    );
  }
  return out;
}

/** The SDK runs of some sessions around a span: the runs a model call may go to instead. */
async function sessionRuns(
  projectId: string,
  sessionIds: readonly string[],
  span: { from: Date; to: Date },
  db: TurnCostDb,
): Promise<LinkTurn[]> {
  return db
    .select({
      id: traceTurns.id,
      sessionId: traceTurns.sessionId,
      startedAt: traceTurns.startedAt,
      endedAt: traceTurns.endedAt,
    })
    .from(traceTurns)
    .where(
      and(
        eq(traceTurns.projectId, projectId),
        eq(traceTurns.lane, "runtime"),
        inArray(traceTurns.sessionId, [...sessionIds]),
        lte(traceTurns.startedAt, span.to),
        gte(traceTurns.endedAt, new Date(span.from.getTime() - LINK_CHAIN_MAX_MS)),
      ),
    );
}

/** The SDK runs' linked calls, and the traces of every call linked (to these runs or their neighbours). */
async function linkedCosts(
  projectId: string,
  runs: readonly Head[],
  db: TurnCostDb,
  maxRows: number,
): Promise<{ costs: Map<string, TurnCost>; linkedTraces: Set<string> }> {
  const costs = new Map<string, TurnCost>();
  const linkedTraces = new Set<string>();
  const seen = new Set<string>();
  let prices: PriceBook | undefined;
  const bySession = new Map<string, Head[]>();
  for (const run of runs)
    bySession.set(run.sessionId, [...(bySession.get(run.sessionId) ?? []), run]);
  for (const sessions of chunks([...bySession.keys()].sort(), SESSION_CHUNK)) {
    const heads = sessions.flatMap((session) =>
      (bySession.get(session) ?? []).map((run) => ({ ...run, lane: "runtime" as const })),
    );
    const span = linkSpanOf(heads);
    if (!span) continue;
    const neighbours = await sessionRuns(projectId, sessions, span, db);
    const all = new Map<string, LinkTurn>(neighbours.map((run) => [run.id, run]));
    for (const head of heads) all.set(head.id, head);
    const runTraces = await loadRunTraces(projectId, [...all.keys()], db);
    const { calls, truncated } = await readLinkCandidates(
      projectId,
      heads,
      maxRows,
      [...runTraces.values()].flatMap((ids) => [...ids]),
    );
    const fresh = calls.filter((call) => !seen.has(call.id));
    if (fresh.length === 0) continue;
    prices ??= await loadPriceBook(projectId, db);
    const assigned = assignModelCalls([...all.values()], fresh, runTraces);
    const requested = new Set(heads.map((head) => head.id));
    for (const [runId, linked] of assigned) {
      for (const call of linked) {
        seen.add(call.id);
        if (call.traceId) linkedTraces.add(call.traceId);
      }
      if (!requested.has(runId) || linked.length === 0) continue;
      const fact = linkedFactOf(linked, prices);
      costs.set(runId, {
        costUsd: fact.costUsd,
        tokens: fact.inputTokens + fact.outputTokens,
        priced: fact.unpricedCalls === 0 && !truncated,
        source: "linked",
      });
    }
  }
  return { costs, linkedTraces };
}

/** The turns' costs from the Postgres `events` rows of their traces, `skip` left out. */
async function eventCosts(
  projectId: string,
  heads: readonly Head[],
  skip: ReadonlySet<string>,
  db: TurnCostDb,
): Promise<Map<string, TurnCost>> {
  const tracesOf = new Map<string, Set<string>>();
  const add = (turnId: string, trace: string) => {
    if (skip.has(trace)) return;
    tracesOf.set(turnId, (tracesOf.get(turnId) ?? new Set<string>()).add(trace));
  };
  const stepTraces = await loadRunTraces(
    projectId,
    heads.map((head) => head.id),
    db,
  );
  for (const [turnId, traces] of stepTraces) for (const trace of traces) add(turnId, trace);
  for (const head of heads)
    if (head.turnSource === "otlp" && head.turnKey.startsWith("otlp:"))
      add(head.id, head.turnKey.slice(5));

  const turnsOf = new Map<string, number>();
  for (const traces of tracesOf.values())
    for (const trace of traces) turnsOf.set(trace, (turnsOf.get(trace) ?? 0) + 1);

  const usageOf = new Map<string, { cost: number | null; tokens: number; unpriced: number }>();
  for (const traces of chunks([...turnsOf.keys()])) {
    const result = await db.execute<{
      trace_id: string;
      cost: string | number | null;
      tokens: string | number | null;
      unpriced: string | number;
    }>(sql`
      select trace_id, sum(cost_usd) as cost,
             sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)) as tokens,
             count(*) filter (where cost_usd is null) as unpriced
        from events
       where project_id = ${projectId}::uuid
         and (cost_usd is not null or input_tokens is not null or output_tokens is not null)
         and trace_id in (${sql.join(
           traces.map((trace) => sql`${trace}`),
           sql`, `,
         )})
       group by trace_id
    `);
    for (const row of result.rows)
      usageOf.set(row.trace_id, {
        cost: row.cost === null ? null : Number(row.cost),
        tokens: Number(row.tokens ?? 0),
        unpriced: Number(row.unpriced),
      });
  }

  const out = new Map<string, TurnCost>();
  for (const [turnId, traces] of tracesOf) {
    let cost: number | null = null;
    let tokens = 0;
    let priced = true;
    let used = false;
    for (const trace of traces) {
      const usage = usageOf.get(trace);
      if (usage === undefined) continue;
      used = true;
      const share = turnsOf.get(trace) ?? 1;
      if (usage.cost !== null) cost = (cost ?? 0) + usage.cost / share;
      tokens += usage.tokens / share;
      if (usage.unpriced > 0) priced = false;
    }
    if (used) out.set(turnId, { costUsd: cost, tokens, priced, source: "events" });
  }
  return out;
}

/**
 * Each turn's cost, tokens and whether every call had a price, by turn id. A
 * turn none of whose calls carried a cost or tokens is absent.
 */
export async function loadTurnCosts(
  projectId: string,
  turnIds: readonly string[],
  db: TurnCostDb = getDb(),
  options: { maxLinkRows?: number } = {},
): Promise<Map<string, TurnCost>> {
  if (turnIds.length === 0) return new Map();
  const heads = await loadHeads(projectId, turnIds, db);
  const { costs, linkedTraces } = await linkedCosts(
    projectId,
    heads.filter((head) => head.lane === "runtime"),
    db,
    options.maxLinkRows ?? MAX_LINK_ROWS,
  );
  const rest = heads.filter((head) => !costs.has(head.id));
  for (const [turnId, cost] of await eventCosts(projectId, rest, linkedTraces, db))
    costs.set(turnId, cost);
  return costs;
}

/**
 * Whether the window holds a model call with a cost: an `events` row sent with
 * one, or an OpenTelemetry model call with tokens (priced when read, as linked
 * calls are). Without one a page shows no cost.
 */
export async function hasCostedModelCalls(
  projectId: string,
  window: { from: Date; to: Date },
  db: TurnCostDb = getDb(),
): Promise<boolean> {
  const result = await db.execute<{ found: boolean }>(sql`
    select exists (
      select 1 from events
       where project_id = ${projectId}::uuid and cost_usd is not null
         and coalesce(occurred_at, received_at) >= ${window.from.toISOString()}::timestamptz
         and coalesce(occurred_at, received_at) < ${window.to.toISOString()}::timestamptz
    ) as found
  `);
  if (result.rows[0]?.found === true) return true;
  const rows = await chRows<{ found: number }>(
    await telemetryReadClient(),
    ch`SELECT 1 AS found FROM ${TRACE_EVENTS}
      WHERE project_id = ${projectId} AND type = ${OTLP_MODEL_CALL_TYPE}
        AND event_time >= ${window.from} AND event_time < ${window.to}
        AND (input_tokens IS NOT NULL OR output_tokens IS NOT NULL)
      LIMIT 1`,
  );
  return rows.length > 0;
}
