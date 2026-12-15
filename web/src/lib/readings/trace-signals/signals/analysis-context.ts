import { and, asc, desc, eq, gte, inArray, lt, max, notInArray, sql, sum } from "drizzle-orm";
import { loadCatalogInventory } from "@/lib/ingest/runtime-catalog/inventory";
import { runtimeCatalogEntries } from "@/lib/ingest/runtime-catalog/schema";
import { toolUsageCounters, traceEvents } from "@/lib/ingest/trace-events/schema";
import { ledgerStartedAt, type SignalsDb } from "@/lib/ledger/closed-turns";
import { traceTurnSteps, traceTurns } from "@/lib/ledger/schema";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { reportServerException } from "@/lib/platform/telemetry";
import { intentGraphClusters } from "@/lib/readings/intent-graph/schema";
import { chDate, payloadFilled, payloadHas, TRACE_EVENTS } from "@/lib/readings/trace-event-reads";
import type { AwaitedFix } from "@/lib/readings/trace-signals/signals/data-fixes";
import { loadOtelFacts } from "@/lib/readings/trace-signals/signals/otel-facts-query";
import type {
  AnalysisContext,
  CatalogEntryFact,
  ClusterFact,
  UsageFact,
} from "@/lib/readings/trace-signals/signals/types";
import { loadPreviousWorkflows } from "@/lib/readings/trace-signals/signals/workflow-previous";
import {
  chooseRunBasis,
  type RunBasisCounts,
} from "@/lib/readings/trace-signals/workflows/run-basis";

/**
 * What a signal run reads besides turns: the catalog, the usage counters, the intent
 * graph's clusters, the OpenTelemetry facts, the previous run's workflows and how the
 * window's runs were cut. Every function takes an injectable `db` so the job tests
 * against PGlite.
 *
 * Owned (ADR-0004): the L4 half of upstream's signals ledger module. The closed-turn
 * readers it shares a file with upstream are `lib/ledger/closed-turns.ts`, so the ledger
 * never imports a reading.
 */

const logger = getLogger("trace-signals/analysis-context");

/**
 * Fixed rows since a reading, per awaited fix (`data-fixes.ts`): closed SDK runs with a
 * turn id, closed runs that called a tool, and turn scopes that sent the user's message.
 * Only the fixes asked for are counted.
 */
export async function countFixesSince(
  projectId: string,
  since: Date,
  fixes: readonly AwaitedFix[],
  db: Pick<SignalsDb, "select"> = getDb(),
): Promise<Partial<Record<AwaitedFix, number>>> {
  const out: Partial<Record<AwaitedFix, number>> = {};
  if (fixes.includes("turn_ids") || fixes.includes("tool_calls")) {
    const [row] = await db
      .select({
        declared: sql<number>`count(*) filter (where ${traceTurns.turnSource} = 'declared')::int`,
        tools: sql<number>`count(*) filter (where ${traceTurns.invokeCount} > 0)::int`,
      })
      .from(traceTurns)
      .where(
        and(
          eq(traceTurns.projectId, projectId),
          eq(traceTurns.status, "closed"),
          gte(traceTurns.endedAt, since),
        ),
      );
    if (fixes.includes("turn_ids")) out.turn_ids = row?.declared ?? 0;
    if (fixes.includes("tool_calls")) out.tool_calls = row?.tools ?? 0;
  }
  const client = fixes.includes("user_messages") ? await telemetryReadClient() : null;
  if (client) {
    const [row] = await chRows<{ n: number }>(
      client,
      ch`SELECT count() AS n FROM ${TRACE_EVENTS}
        WHERE project_id = ${projectId} AND type = 'turn_start' AND received_at >= ${since}
          AND ${payloadFilled("user_message")}`,
    );
    out.user_messages = Number(row?.n ?? 0);
  } else if (fixes.includes("user_messages")) {
    const [row] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(traceEvents)
      .where(
        and(
          eq(traceEvents.projectId, projectId),
          eq(traceEvents.type, "turn_start"),
          gte(traceEvents.receivedAt, since),
          sql`coalesce(${traceEvents.payload} ->> 'user_message', '') <> ''`,
        ),
      );
    out.user_messages = row?.n ?? 0;
  }
  return out;
}

/** Catalog entries as the detectors read them, plus the corpus fingerprint. */
export async function loadCatalogFacts(
  projectId: string,
  db: Pick<SignalsDb, "select"> = getDb(),
): Promise<{ entries: CatalogEntryFact[]; fingerprint: string | null }> {
  const inventory = await loadCatalogInventory(projectId, db);
  return {
    entries: inventory.entries.map((e) => ({
      kind: e.kind,
      entryId: e.entryId,
      name: e.name,
      searchable: e.searchable,
    })),
    fingerprint: inventory.entryCount > 0 ? inventory.fingerprint : null,
  };
}

/** `tool_usage_counters` summed over sources. */
export async function loadUsageFacts(
  projectId: string,
  db: Pick<SignalsDb, "select"> = getDb(),
): Promise<UsageFact[]> {
  const rows = await db
    .select({
      toolId: toolUsageCounters.toolId,
      calls: sum(toolUsageCounters.calls).mapWith(Number),
      lastUsedAt: max(toolUsageCounters.lastUsedAt),
    })
    .from(toolUsageCounters)
    .where(eq(toolUsageCounters.projectId, projectId))
    .groupBy(toolUsageCounters.toolId);
  return rows.flatMap((r) =>
    r.lastUsedAt ? [{ toolId: r.toolId, calls: r.calls ?? 0, lastUsedAt: r.lastUsedAt }] : [],
  );
}

/**
 * Cluster sizes of the project's largest intent graph, or null without one. A read
 * failure (the table missing on an old schema, say) is logged and treated as no graph:
 * `fragmented_intents` is then simply not measured.
 */
export async function loadClusterFacts(
  projectId: string,
  db: Pick<SignalsDb, "select"> = getDb(),
): Promise<ClusterFact[] | null> {
  try {
    const [largest] = await db
      .select({ graphKey: intentGraphClusters.graphKey, n: sql<number>`count(*)::int` })
      .from(intentGraphClusters)
      .where(eq(intentGraphClusters.projectId, projectId))
      .groupBy(intentGraphClusters.graphKey)
      .orderBy(desc(sql`count(*)`), asc(intentGraphClusters.graphKey))
      .limit(1);
    if (!largest) return null;
    return await db
      .select({ memberCount: intentGraphClusters.memberCount })
      .from(intentGraphClusters)
      .where(
        and(
          eq(intentGraphClusters.projectId, projectId),
          eq(intentGraphClusters.graphKey, largest.graphKey),
        ),
      );
  } catch (err) {
    logger.error(
      { err, project_id: projectId },
      "intent graph clusters unreadable for trace signals",
    );
    reportServerException(err, "system:trace-signals", {
      project_id: projectId,
      operation: "trace_signals_load_clusters",
    });
    return null;
  }
}

/** Everything a run reads besides turns. */
export async function loadAnalysisContext(
  projectId: string,
  /** `scanStart`: where the reading's daily buckets begin; absent, `start`. */
  window: { start: Date; end: Date; scanStart?: Date },
  db: SignalsDb = getDb(),
  /** What `loadOtelFacts` reads beyond the facts: root spans, an emitter's own argument hash. */
  options: { runFacts?: boolean; emitterArgHash?: boolean } = {},
): Promise<{ context: AnalysisContext; fingerprint: string | null }> {
  const [catalog, usage, clusters, startedAt, otel, previousWorkflows, basisCounts, experiment] =
    await Promise.all([
      loadCatalogFacts(projectId, db),
      loadUsageFacts(projectId, db),
      loadClusterFacts(projectId, db),
      ledgerStartedAt(projectId, db),
      loadOtelFacts(projectId, window, db, undefined, options),
      loadPreviousWorkflows(projectId, db),
      loadRunBasisCounts(projectId, window, db),
      loadExperimentSearches(
        projectId,
        { from: window.scanStart ?? window.start, to: window.end },
        db,
      ),
    ]);
  return {
    context: {
      windowStart: window.start,
      windowEnd: window.end,
      ledgerStartedAt: startedAt,
      catalog: catalog.entries,
      usage,
      clusters,
      otel,
      previousWorkflows,
      runBasis: chooseRunBasis(basisCounts),
      ...(experiment.size > 0 ? { experimentSearches: experiment } : {}),
    },
    fingerprint: catalog.fingerprint,
  };
}

/** Experiment events read at most: past it, the oldest are left out (their turns may read blind). */
export const MAX_EXPERIMENT_EVENTS = 200_000;

/**
 * The searches shadow experiments sent as `experiment_*` events, by session (RP-1801,
 * `experiment-search.ts`): their turns have no search step and are not blind.
 */
export async function loadExperimentSearches(
  projectId: string,
  range: { from: Date; to: Date },
  db: Pick<SignalsDb, "select"> = getDb(),
): Promise<Map<string, number[]>> {
  const client = await telemetryReadClient();
  const rows = client
    ? (
        await chRows<{ sessionId: string; occurredAt: string }>(
          client,
          ch`SELECT session_id AS sessionId, occurred_at AS occurredAt FROM ${TRACE_EVENTS}
            WHERE project_id = ${projectId} AND startsWith(type, 'experiment_')
              AND session_id IS NOT NULL
              AND occurred_at >= ${range.from} AND occurred_at < ${range.to}
            ORDER BY occurred_at DESC
            LIMIT ${MAX_EXPERIMENT_EVENTS}`,
        )
      ).map((row) => ({ sessionId: row.sessionId, occurredAt: chDate(row.occurredAt) }))
    : await db
        .select({ sessionId: traceEvents.sessionId, occurredAt: traceEvents.occurredAt })
        .from(traceEvents)
        .where(
          and(
            eq(traceEvents.projectId, projectId),
            sql`starts_with(${traceEvents.type}, 'experiment_')`,
            sql`${traceEvents.sessionId} is not null`,
            gte(traceEvents.occurredAt, range.from),
            lt(traceEvents.occurredAt, range.to),
          ),
        )
        .orderBy(desc(traceEvents.occurredAt))
        .limit(MAX_EXPERIMENT_EVENTS);
  const bySession = new Map<string, number[]>();
  for (const row of rows) {
    if (!row.sessionId || !row.occurredAt) continue;
    const times = bySession.get(row.sessionId) ?? [];
    times.push(row.occurredAt.getTime());
    bySession.set(row.sessionId, times);
  }
  for (const times of bySession.values()) times.sort((a, b) => a - b);
  return bySession;
}

/**
 * How the window's closed runs were cut (`workflows/run-basis.ts`), counted before the
 * reading so the whole of it, not only the workflows, reads the fixed runs once there are
 * enough of them.
 */
export async function loadRunBasisCounts(
  projectId: string,
  window: { start: Date; end: Date },
  db: Pick<SignalsDb, "select"> = getDb(),
): Promise<RunBasisCounts> {
  const inferred = sql`${traceTurns.turnSource} = 'inferred'`;
  const [row] = await db
    .select({
      runs: sql<number>`count(*)::int`,
      withTools: sql<number>`count(*) filter (where ${traceTurns.distinctTools} > 0)::int`,
      inferred: sql<number>`count(*) filter (where ${inferred})::int`,
      capped: sql<number>`count(*) filter (where ${inferred} and ${traceTurns.endedBy} = 'cap')::int`,
      exactMulti: sql<number>`count(*) filter (where not ${inferred} and ${traceTurns.distinctTools} >= 2)::int`,
      exactSince: sql<
        string | null
      >`min(${traceTurns.startedAt}) filter (where not ${inferred} and ${traceTurns.distinctTools} >= 2)::text`,
      inferredMulti: sql<number>`count(*) filter (where ${inferred} and ${traceTurns.distinctTools} >= 2)::int`,
    })
    .from(traceTurns)
    .where(
      and(
        eq(traceTurns.projectId, projectId),
        eq(traceTurns.status, "closed"),
        gte(traceTurns.endedAt, window.start),
        lt(traceTurns.endedAt, window.end),
      ),
    );
  return {
    runs: row?.runs ?? 0,
    runsWithTools: row?.withTools ?? 0,
    inferred: row?.inferred ?? 0,
    inferredCapped: row?.capped ?? 0,
    exactMultiTool: row?.exactMulti ?? 0,
    exactSince: row?.exactSince ? new Date(row.exactSince).getTime() : null,
    inferredMultiTool: row?.inferredMulti ?? 0,
  };
}

/**
 * Which of these tools have an ok call in the window, in one query. Any lane
 * counts: an ok call shows the tool exists, unless its result says otherwise.
 */
export async function loadSucceededTools(
  projectId: string,
  toolIds: readonly string[],
  window: { windowStart: Date; windowEnd: Date },
  db: Pick<SignalsDb, "select"> = getDb(),
): Promise<Set<string>> {
  if (toolIds.length === 0) return new Set();
  const client = await telemetryReadClient();
  if (client) return succeededToolsFromClickHouse(client, projectId, toolIds, window, db);
  const rows = await db
    .select({ targetId: traceTurnSteps.targetId })
    .from(traceTurnSteps)
    .leftJoin(
      traceEvents,
      and(eq(traceEvents.id, traceTurnSteps.traceEventId), eq(traceEvents.projectId, projectId)),
    )
    .where(
      and(
        eq(traceTurnSteps.projectId, projectId),
        eq(traceTurnSteps.targetType, "tool"),
        inArray(traceTurnSteps.targetId, [...toolIds]),
        eq(traceTurnSteps.outcome, "ok"),
        sql`${traceEvents.payload} -> 'result_no_such_tool' is null`,
        gte(traceTurnSteps.occurredAt, window.windowStart),
        lt(traceTurnSteps.occurredAt, window.windowEnd),
      ),
    )
    .groupBy(traceTurnSteps.targetId);
  return new Set(rows.flatMap((r) => (r.targetId ? [r.targetId] : [])));
}

/** How far a step's time may be from its event's, for the window of the events' read. */
const STEP_EVENT_SLACK_MS = 24 * 60 * 60_000;

/**
 * `loadSucceededTools` on ClickHouse (ADR-0025), in two steps: the window's tool events whose
 * result said no such tool exists, from ClickHouse (few), then the ok steps without them.
 */
async function succeededToolsFromClickHouse(
  client: NonNullable<Awaited<ReturnType<typeof telemetryReadClient>>>,
  projectId: string,
  toolIds: readonly string[],
  window: { windowStart: Date; windowEnd: Date },
  db: Pick<SignalsDb, "select">,
): Promise<Set<string>> {
  const flagged = await chRows<{ id: string }>(
    client,
    ch`SELECT id FROM ${TRACE_EVENTS}
      WHERE project_id = ${projectId} AND ${payloadHas("result_no_such_tool")}
        AND event_time >= ${new Date(window.windowStart.getTime() - STEP_EVENT_SLACK_MS)}
        AND event_time < ${new Date(window.windowEnd.getTime() + STEP_EVENT_SLACK_MS)}`,
  );
  const rows = await db
    .select({ targetId: traceTurnSteps.targetId })
    .from(traceTurnSteps)
    .where(
      and(
        eq(traceTurnSteps.projectId, projectId),
        eq(traceTurnSteps.targetType, "tool"),
        inArray(traceTurnSteps.targetId, [...toolIds]),
        eq(traceTurnSteps.outcome, "ok"),
        flagged.length > 0
          ? notInArray(
              traceTurnSteps.traceEventId,
              flagged.map((row) => row.id),
            )
          : undefined,
        gte(traceTurnSteps.occurredAt, window.windowStart),
        lt(traceTurnSteps.occurredAt, window.windowEnd),
      ),
    )
    .groupBy(traceTurnSteps.targetId);
  return new Set(rows.flatMap((r) => (r.targetId ? [r.targetId] : [])));
}

/** Display names of the project's catalog entries, by entry id. Names only, for claims and chips. */
export async function loadCatalogNames(
  projectId: string,
  db: Pick<SignalsDb, "select"> = getDb(),
): Promise<Map<string, string>> {
  const rows = await db
    .select({ entryId: runtimeCatalogEntries.entryId, name: runtimeCatalogEntries.name })
    .from(runtimeCatalogEntries)
    .where(eq(runtimeCatalogEntries.projectId, projectId))
    .orderBy(asc(runtimeCatalogEntries.kind), asc(runtimeCatalogEntries.entryId));
  return new Map(rows.map((r) => [r.entryId, r.name]));
}

/** The tools of the project's catalog with what they say: description and input schema. */
export async function loadCatalogTools(
  projectId: string,
  db: Pick<SignalsDb, "select"> = getDb(),
): Promise<{ id: string; name: string; description: string; inputSchema: unknown }[]> {
  return db
    .select({
      id: runtimeCatalogEntries.entryId,
      name: runtimeCatalogEntries.name,
      description: runtimeCatalogEntries.description,
      inputSchema: runtimeCatalogEntries.inputSchema,
    })
    .from(runtimeCatalogEntries)
    .where(
      and(eq(runtimeCatalogEntries.projectId, projectId), eq(runtimeCatalogEntries.kind, "tool")),
    )
    .orderBy(asc(runtimeCatalogEntries.entryId));
}
