import { and, desc, eq, gte, isNotNull } from "drizzle-orm";
import { readTraceEvents } from "@/lib/ingest/trace-events/clickhouse-read";
import { RUNTIME_EVENT_RETENTION_DAYS } from "@/lib/ingest/trace-events/maintenance";
import { intentGraphRuntimeStatus } from "@/lib/ingest/trace-events/schema";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import type { IntentGraphDb } from "@/lib/readings/intent-graph/queries";
import { intentGraphShadowTurns } from "@/lib/readings/intent-graph/schema";
import { cloudGraphSource } from "@/lib/readings/intent-types/wire";
import type { EvaluableSelection } from "@/lib/synthesis/quality/ground-truth";
import {
  loadEvaluableSelections,
  loadServedOnlySelections,
  MAX_SELECTIONS,
  type QualityQueriesDb,
  type QualitySelections,
} from "@/lib/synthesis/quality/queries";
import { boostExperimentName } from "./boost-view";
import {
  boostingGraphKeysSinceCh,
  firstBoostFromGraphAtCh,
  outcomesAroundLiveCh,
  type RuntimeGraph,
} from "./clickhouse-trace-events";

/**
 * The Boost reads Adaptive ranking compares a graph with: what a runtime reported, or the fold's
 * shadow turns, and the outcomes around the moment a graph went live. They read the quality
 * selections, so they sit above the graph's own queries. Owned (ADR-0004): cut from upstream's
 * `intent-graph/queries.ts`.
 *
 * Their `trace_events` and `trace_event_hits` reads run on ClickHouse (`clickhouse-trace-events.ts`).
 */

/** `otel_logs` keeps 30 days, so that is the widest window a boost read can see. */
export const BOOST_WINDOW_DAYS = 30;

/** A shadow turn as a selection, saying whether the runtime or Cloud produced its two lists. */
export interface ShadowSelection extends EvaluableSelection {
  reported: boolean;
}

/**
 * Cloud's shadow turns as the two-arm selections the Boost panel scores:
 * `baseline` is the plain ranking, `adaptive` the one with the graph. The arm
 * that served is `adaptive` on turns folded while the graph was live, so the
 * online boundary falls where the graph went live. Only turns with an invoked
 * tool are returned: a search the agent did not act on has nothing to score.
 */
export async function loadShadowSelections(
  projectId: string,
  graphKey: string,
  since: Date,
  db: IntentGraphDb = getDb(),
  limit: number = MAX_SELECTIONS,
): Promise<ShadowSelection[]> {
  const shadow = {
    searchEventId: intentGraphShadowTurns.searchEventId,
    occurredAt: intentGraphShadowTurns.occurredAt,
    plainIds: intentGraphShadowTurns.plainIds,
    boostedIds: intentGraphShadowTurns.boostedIds,
    live: intentGraphShadowTurns.live,
    reported: intentGraphShadowTurns.reported,
    invokedToolId: intentGraphShadowTurns.invokedToolId,
  };
  const where = and(
    eq(intentGraphShadowTurns.projectId, projectId),
    eq(intentGraphShadowTurns.graphKey, graphKey),
    gte(intentGraphShadowTurns.occurredAt, since),
    isNotNull(intentGraphShadowTurns.invokedToolId),
  );
  const order = [
    desc(intentGraphShadowTurns.occurredAt),
    desc(intentGraphShadowTurns.searchEventId),
  ] as const;
  // The search itself, for the examples beside a tool: gone once the event ages out.
  const turns = await db
    .select(shadow)
    .from(intentGraphShadowTurns)
    .where(where)
    .orderBy(...order)
    .limit(limit);
  const events = await readTraceEvents(
    db,
    projectId,
    { ids: turns.map((row) => row.searchEventId) },
    ["id", "query"],
  );
  const queries = new Map(events.map((event) => [event.id, event.query]));
  const rows: ShadowRow[] = turns.map((row) => ({
    ...row,
    query: queries.get(row.searchEventId) ?? null,
  }));
  return rows.reverse().map((row) => ({
    selectionId: row.searchEventId,
    occurredAt: row.occurredAt,
    query: row.query ?? null,
    arms: [
      {
        arm: "baseline",
        role: row.live ? ("shadow" as const) : ("serving" as const),
        resultIds: row.plainIds,
      },
      {
        arm: "adaptive",
        role: row.live ? ("serving" as const) : ("shadow" as const),
        resultIds: row.boostedIds,
      },
    ],
    invokedToolId: row.invokedToolId,
    invokedRank: null,
    reported: row.reported,
  }));
}

type ShadowRow = Pick<
  typeof intentGraphShadowTurns.$inferSelect,
  "searchEventId" | "occurredAt" | "plainIds" | "boostedIds" | "live" | "reported" | "invokedToolId"
> & { query: string | null };

export interface BoostSelections extends QualitySelections {
  /** True when some selection is Cloud's own lexical replay rather than what a runtime reported. */
  estimated: boolean;
  /** How many selections carry the runtime's own two rankings (`base_hits` on the search). */
  reportedCount: number;
}

/**
 * The selections a graph's Boost panel scores, oldest first. What a runtime
 * reported for the experiment `adaptive-ranking:<graph key>` wins when there is
 * any: both arms' real rankings and the invoked tool. Otherwise the shadow
 * turns: the runtime's own two rankings where the search carried `base_hits`,
 * Cloud's replay elsewhere, the latter marked as an estimate.
 */
export async function loadBoostSelections(
  projectId: string,
  graphKey: string,
  now: Date = new Date(),
  db: QualityQueriesDb & IntentGraphDb = getDb(),
): Promise<BoostSelections> {
  const name = boostExperimentName(graphKey);
  const window = {
    since: new Date(now.getTime() - BOOST_WINDOW_DAYS * 24 * 60 * 60 * 1000),
    until: new Date(now.getTime() + 60 * 1000),
  };
  // Offline turns ran the reference arm alone, so they never produced a
  // comparison; they still count, scored on the reference, once merged in
  // stored order with the shadow-tested ones.
  const [compared, servedOnly] = await Promise.all([
    loadEvaluableSelections(projectId, name, window, db),
    loadServedOnlySelections(projectId, name, window, db),
  ]);
  if (compared.selections.length > 0 || servedOnly.length > 0) {
    if (servedOnly.length === 0)
      return { ...compared, estimated: false, reportedCount: compared.selections.length };
    const selections = [...compared.selections, ...servedOnly].sort(
      (a, b) =>
        a.occurredAt.getTime() - b.occurredAt.getTime() ||
        a.selectionId.localeCompare(b.selectionId),
    );
    return {
      selections,
      diagnostics: { ...compared.diagnostics, selectionCount: selections.length },
      estimated: false,
      reportedCount: compared.selections.length,
    };
  }
  const shadow = await loadShadowSelections(projectId, graphKey, window.since, db);
  const reportedCount = shadow.filter((turn) => turn.reported).length;
  return {
    selections: shadow,
    diagnostics: {
      ...compared.diagnostics,
      selectionCount: shadow.length,
      invocationCount: shadow.length,
      rankedSelectionCount: shadow.length,
    },
    estimated: shadow.length > reportedCount,
    reportedCount,
  };
}

/** One stretch of a runtime's traffic, read from what it served and what the agent then called. */
export interface RuntimeOutcomes {
  /** Turns with a search and a turn id. */
  turns: number;
  /**
   * Tool calls whose tool was in the first five results of the search before
   * it in the same turn; null without any.
   */
  recallAt5: number | null;
}

/**
 * The same runtime traffic before and after a graph went live: was the tool
 * the agent used in the list it was served. Read from the events the runtime
 * already sends. For a per-source graph only that source counts; for the
 * merged graph, every one. It is a before-and-after, not an experiment: other
 * things may have changed.
 */
export async function loadOutcomesAroundLive(
  projectId: string,
  graphKey: string,
  liveAt: Date,
  days: number = 14,
  now: Date = new Date(),
): Promise<{ before: RuntimeOutcomes; after: RuntimeOutcomes }> {
  const sourceId = cloudGraphSource(graphKey);
  const from = new Date(liveAt.getTime() - days * 86_400_000);
  const until = new Date(Math.min(now.getTime(), liveAt.getTime() + days * 86_400_000));
  const rows = await outcomesAroundLiveCh(await telemetryReadClient(), {
    projectId,
    sourceId,
    liveAt,
    from,
    until,
  });
  return { before: outcomesOf(rows, false), after: outcomesOf(rows, true) };
}

function outcomesOf(
  rows: readonly { after: boolean; turns: number; confirmed: number; at5: number }[],
  after: boolean,
): RuntimeOutcomes {
  const r = rows.find((row) => row.after === after);
  const confirmed = Number(r?.confirmed ?? 0);
  return {
    turns: Number(r?.turns ?? 0),
    recallAt5: confirmed === 0 ? null : Number(r?.at5 ?? 0) / confirmed,
  };
}

/** The project's runtimes ranking from a graph (this one, or any): the status rows of the CH reads. */
async function runtimeGraphs(
  db: IntentGraphDb,
  projectId: string,
  graphKey: string | null,
): Promise<RuntimeGraph[]> {
  const rows = await db
    .select({
      sourceId: intentGraphRuntimeStatus.sourceId,
      graphKey: intentGraphRuntimeStatus.graphKey,
    })
    .from(intentGraphRuntimeStatus)
    .where(
      and(
        eq(intentGraphRuntimeStatus.projectId, projectId),
        graphKey === null
          ? isNotNull(intentGraphRuntimeStatus.graphKey)
          : eq(intentGraphRuntimeStatus.graphKey, graphKey),
      ),
    );
  return rows.flatMap((row) =>
    row.graphKey === null ? [] : [{ sourceId: row.sourceId, graphKey: row.graphKey }],
  );
}

/**
 * Graph keys some runtime boosted from since `since`: a `usage_boost` from a
 * source while it was ranking from that key. What separates a live graph
 * nobody uses from one that is changing results. Bounded to `since` on the
 * (project, type, time) index.
 */
export async function listBoostingGraphKeysSince(
  projectId: string,
  since: Date,
  db: IntentGraphDb = getDb(),
): Promise<Set<string>> {
  return boostingGraphKeysSinceCh(
    await telemetryReadClient(),
    projectId,
    since,
    await runtimeGraphs(db, projectId, null),
  );
}

/**
 * When runtimes started boosting from a stored graph: the earliest
 * `usage_boost` from a source while it was ranking from this graph key. Null
 * until a runtime has both reported and boosted. For the cloud graph this is
 * the start of the online period. Bounded to event retention: an older boost
 * has no events left to show for it anyway.
 */
export async function firstBoostFromGraphAt(
  projectId: string,
  graphKey: string,
  db: IntentGraphDb = getDb(),
  now: Date = new Date(),
): Promise<Date | null> {
  const windowStart = new Date(now.getTime() - RUNTIME_EVENT_RETENTION_DAYS * 86_400_000);
  return firstBoostFromGraphAtCh(
    await telemetryReadClient(),
    projectId,
    windowStart,
    await runtimeGraphs(db, projectId, graphKey),
  );
}
