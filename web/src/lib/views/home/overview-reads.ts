import { and, eq, sql } from "drizzle-orm";
import {
  type DailyAggregateRow,
  getDailyAggregates,
  getPromptCacheTotals,
  type PromptCacheTotals,
} from "@/lib/ingest/otlp/queries";
import { ch, chRows, fromChDateTimeOrNull } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import {
  type BoundReadDb,
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { featureEnabled } from "@/lib/platform/experimental-features";
import { getLogger } from "@/lib/platform/logger";
import { type RecentBurst, readRecentBursts } from "@/lib/readings/session-issues/bursts";
import {
  type AgentHealthPlanLimits,
  type HealthPageModel,
  LOW_CONFIDENCE_FLOOR,
  type WindowDays,
} from "@/lib/readings/trace-signals/view";
import { matchQualityProposals } from "@/lib/synthesis/match-quality/schema";
import {
  getTraceAggregates,
  getTraceDailyAggregatesFromSummaries,
  getTracesIngestDiagnostics,
  type TraceAggregateSummary,
  type TraceDailyAggregate,
  type TracesIngestDiagnostics,
} from "@/lib/synthesis/traces/queries";
import {
  countAlertRuleStates,
  listAddedAlertRules,
  listAlertingRules,
} from "@/lib/views/alerts/store";
import type { AddedAlertRule, AlertingRule, AlertRuleCounts } from "@/lib/views/alerts/types";
import { sessionFixesEnabled } from "@/lib/views/fixes/gate";
import { loadFixes } from "@/lib/views/fixes/load";
import { sharedFixedWindowCache } from "@/lib/views/health/fixed-window-cache";
import { loadHealthPageModel } from "@/lib/views/health/page-model";
import { healthOneIssueListEnabled } from "@/lib/views/health/session-issues/gate";
import type { FixesSlice, IntentsRead, TasksRead } from "@/lib/views/home/glance";
import { readIntents, readTasks } from "@/lib/views/home/glance-queries";
import {
  mcpServerEvals,
  mcpServerRepos,
  type SystemFacts,
} from "@/lib/views/project-entities/systems-facts";
import type { SystemsRows } from "@/lib/views/project-entities/systems-reads";
import { readTopology, type Topology } from "@/lib/views/project-entities/topology";
import { createTopologyReads } from "@/lib/views/project-entities/topology-reads";

/**
 * The Overview's reads, one function each, under a statement timeout. Every one may throw: the
 * loader (`focused-load`) decides what a failure costs.
 */

export interface OverviewReadScope {
  projectId: string;
  organization: Parameters<typeof loadFixes>[0]["organization"];
  current: { since: Date; until: Date };
  /** The window that the change figures compare with. */
  before: { since: Date; until: Date };
  now: Date;
  /** Another database than the pool's, in tests. */
  db?: ReturnType<typeof getDb>;
}

/** What the Ratel SDK reported in a window: searches, tool calls and skill runs. */
export interface SdkActivity {
  searches: number;
  toolCalls: number;
  skillRuns: number;
}

/** One UTC day of SDK activity. */
export interface SdkDay extends SdkActivity {
  day: string;
}

export const readTraces = (at: OverviewReadScope): Promise<TraceAggregateSummary> =>
  withStatementTimeout((db) => getTraceAggregates(at.projectId, at.current, db), {
    operation: "overview_trace_aggregate",
    db: at.db,
  });

export const readTelemetry = (at: OverviewReadScope): Promise<TracesIngestDiagnostics> =>
  supplementary(at, "overview_telemetry", (db) => getTracesIngestDiagnostics(at.projectId, db));

/** The Overview shows no example turns: none are read. */
export const readHealth = (
  at: OverviewReadScope,
  windowDays: WindowDays,
  limits: AgentHealthPlanLimits,
): Promise<HealthPageModel> =>
  loadHealthPageModel(
    { projectId: at.projectId, windowDays, lowConfidenceFloor: LOW_CONFIDENCE_FLOOR },
    process.env.NODE_ENV,
    {
      getLimits: async () => ({ ...limits, agentHealthEvidenceTurns: 0 }),
      // The window's reading is shared with Agent health; a cold one never holds the Overview.
      ...(at.db
        ? { db: at.db, now: () => at.now }
        : { fixedWindowCache: sharedFixedWindowCache(), waitForColdReading: false }),
    },
  );

export const readFixes = (at: OverviewReadScope): Promise<FixesSlice> =>
  loadFixes({
    projectId: at.projectId,
    organization: at.organization,
    now: at.now,
    topics: false,
    ...(at.db ? { deps: { db: at.db } } : {}),
  });

export const readPreviousTraces = (at: OverviewReadScope): Promise<TraceAggregateSummary> =>
  supplementary(at, "overview_previous_aggregate", (db) =>
    getTraceAggregates(at.projectId, at.before, db),
  );

/**
 * Off the per-trace summary table, not another pass over the spans: a spark is worth a sweep
 * interval of lag, never a second rollup.
 */
export const readDailyTraces = (at: OverviewReadScope): Promise<TraceDailyAggregate[]> =>
  supplementary(at, "overview_trace_daily", (db) =>
    getTraceDailyAggregatesFromSummaries(at.projectId, at.current, db),
  );

export const readDailyAggregates = (at: OverviewReadScope): Promise<DailyAggregateRow[]> =>
  getDailyAggregates(at.projectId, at.current.since, at.current.until, at.db);

/**
 * The errors that hit several sessions at once in the last day, for the row that leads Needs
 * attention. Behind `sessionIssues` (`sessionFixesEnabled`): off,
 * nothing is read and the list is as it was.
 */
// With `sessionIssues` on, the Session issues page a burst opens is gone: Overview lists none.
export const readBursts = async (at: OverviewReadScope): Promise<RecentBurst[]> =>
  (await sessionFixesEnabled(at.organization)) &&
  !(await healthOneIssueListEnabled(at.organization))
    ? supplementary(at, "overview_error_bursts", (db) =>
        readRecentBursts(db, { projectId: at.projectId, now: at.now }),
      )
    : [];

/**
 * Whether the map widget draws the isometric map (`isometricMap`) in place of the flat one, for
 * the project's organization. Off when it cannot be read.
 */
export const readIsometricMap = async (at: OverviewReadScope): Promise<boolean> => {
  try {
    return await featureEnabled("isometricMap", {
      organizationId: at.organization.id,
      projectId: at.projectId,
    });
  } catch {
    return false;
  }
};

/**
 * The map's graph. With `isometricMap` on it also reads the systems the isometric map draws
 * (LLM providers, MCP clients) and their facts (repositories, evals, cost), in a transaction of
 * their own: when that read fails or runs out of time, the map still draws, without them.
 */
export const readTopologyMap = async (at: OverviewReadScope): Promise<Topology> => {
  const extras = (await readIsometricMap(at)) ? readMapExtras(at) : null;
  return withStatementTimeout(
    (db) =>
      readTopology(at.projectId, at.current, {
        ...createTopologyReads(db),
        systems: extras && (() => extras.then((read) => read.systems)),
        facts: extras && (() => extras.then((read) => read.facts)),
      }),
    { operation: "overview_focused_topology", timeoutMs: supplementaryReadTimeoutMs(), db: at.db },
  );
};

export const readPendingRewrites = (at: OverviewReadScope): Promise<number> =>
  supplementary(at, "overview_pending_rewrites", (db) => countPendingRewrites(at.projectId, db));

/** The SDK reads run on ClickHouse (RTL-2267), outside the Postgres statement timeout. */
export const readSdkDays = (at: OverviewReadScope): Promise<SdkDay[]> =>
  countSdkActivityByDay(at.projectId, at.current);

export const readSdkPrevious = (at: OverviewReadScope): Promise<SdkActivity> =>
  countSdkActivity(at.projectId, at.before);

export const readSdkLatestAt = (at: OverviewReadScope): Promise<Date | null> =>
  latestSdkEventAt(at.projectId);

export const readIntentsGlance = (at: OverviewReadScope): Promise<IntentsRead | null> =>
  supplementary(at, "overview_intents", (db) => readIntents(db, at.projectId));

export const readTasksGlance = (at: OverviewReadScope): Promise<TasksRead | null> =>
  supplementary(at, "overview_tasks", (db) => readTasks(db, at.projectId));

/** The alert rules that alert now. */
export const readAlerting = (at: OverviewReadScope): Promise<AlertingRule[]> =>
  supplementary(at, "overview_alerting_rules", (db) => listAlertingRules(at.projectId, db));

export const readAddedAlerts = (at: OverviewReadScope, since: Date): Promise<AddedAlertRule[]> =>
  supplementary(at, "overview_added_alert_rules", (db) =>
    listAddedAlertRules(at.projectId, since, db),
  );

export const readAlertRuleCounts = (at: OverviewReadScope): Promise<AlertRuleCounts> =>
  supplementary(at, "overview_alert_rule_counts", (db) => countAlertRuleStates(at.projectId, db));

export const readPromptCache = (at: OverviewReadScope): Promise<PromptCacheTotals> =>
  supplementary(at, "overview_prompt_cache", (db) =>
    getPromptCacheTotals(at.projectId, at.current.since, at.current.until, db),
  );

function supplementary<T>(
  { db }: OverviewReadScope,
  operation: string,
  read: (db: BoundReadDb) => Promise<T>,
): Promise<T> {
  return withStatementTimeout(read, { operation, timeoutMs: supplementaryReadTimeoutMs(), db });
}

/** The SDK event types Overview counts: a search, a tool call, a skill run. */
const SDK_TYPES = {
  search: "searches",
  invoke_start: "toolCalls",
  skill_invoke: "skillRuns",
} as const;
type SdkType = keyof typeof SDK_TYPES;

/** The SDK events of a window, on ClickHouse's `trace_events`. */
function chSdkWhere(projectId: string, window: { since: Date; until: Date }) {
  return ch`project_id = ${projectId} AND type IN ${Object.keys(SDK_TYPES)}
    AND event_time >= ${window.since} AND event_time < ${window.until}`;
}

/** SDK events in a window, by kind, from ClickHouse (RTL-2267). */
export async function countSdkActivity(
  projectId: string,
  window: { since: Date; until: Date },
): Promise<SdkActivity> {
  const rows = await chRows<{ type: string; count: number }>(
    await telemetryReadClient(),
    ch`SELECT type, toInt32(count()) AS count FROM trace_events FINAL
      WHERE ${chSdkWhere(projectId, window)} GROUP BY type`,
  );
  const activity: SdkActivity = { searches: 0, toolCalls: 0, skillRuns: 0 };
  for (const row of rows) {
    const key = SDK_TYPES[row.type as SdkType];
    if (key) activity[key] = row.count;
  }
  return activity;
}

/** SDK events in a window, by UTC day and kind, oldest day first; days without any are left out. */
export async function countSdkActivityByDay(
  projectId: string,
  window: { since: Date; until: Date },
): Promise<SdkDay[]> {
  const rows = await chRows<{ day: string; type: string; count: number }>(
    await telemetryReadClient(),
    ch`SELECT toString(toDate(event_time, 'UTC')) AS day, type, toInt32(count()) AS count
      FROM trace_events FINAL
      WHERE ${chSdkWhere(projectId, window)} GROUP BY day, type`,
  );
  const byDay = new Map<string, SdkDay>();
  for (const row of rows) {
    const key = SDK_TYPES[row.type as SdkType];
    if (!key) continue;
    const entry = byDay.get(row.day) ?? { day: row.day, searches: 0, toolCalls: 0, skillRuns: 0 };
    entry[key] += row.count;
    byDay.set(row.day, entry);
  }
  return [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

/** The newest SDK search, tool call or skill run, from ClickHouse. */
export async function latestSdkEventAt(projectId: string): Promise<Date | null> {
  const [row] = await chRows<{ latest: string | null }>(
    await telemetryReadClient(),
    ch`SELECT if(count() = 0, NULL, toString(max(event_time))) AS latest FROM trace_events FINAL
      WHERE project_id = ${projectId} AND type IN ${Object.keys(SDK_TYPES)}`,
  );
  return fromChDateTimeOrNull(row?.latest);
}

export function newest(a: Date | null, b: Date | null): Date | null {
  if (a === null) return b;
  if (b === null) return a;
  return a > b ? a : b;
}

/** Suggested rewrites still waiting for a person, across every run. */
export async function countPendingRewrites(
  projectId: string,
  db: BoundReadDb = getDb(),
): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(matchQualityProposals)
    .where(
      and(
        eq(matchQualityProposals.projectId, projectId),
        eq(matchQualityProposals.status, "pending"),
      ),
    );
  return row?.count ?? 0;
}

export function latestEventAt({
  latestEventAt: event,
  latestSpanAt: span,
}: TracesIngestDiagnostics): Date | null {
  if (event === null) return span;
  if (span === null) return event;
  return event > span ? event : span;
}

const log = getLogger("views.overview-reads");

/** The isometric map's extra reads; empty when they fail. */
async function readMapExtras(
  at: OverviewReadScope,
): Promise<{ systems: SystemsRows; facts: SystemFacts }> {
  const [{ systems, facts }, serverEvals] = await Promise.all([
    readMapSystems(at),
    // On its own: when it fails, the agents keep what they show.
    supplementary(at, "overview_map_server_evals", (db) =>
      mcpServerEvals(db, at.projectId, at.current),
    ).catch((error: unknown) => {
      log.warn({ event: "overview_map_server_evals_failed", error: String(error) });
      return undefined;
    }),
  ]);
  return { systems, facts: { ...facts, ...(serverEvals ? { serverEvals } : {}) } };
}

function readMapSystems(
  at: OverviewReadScope,
): Promise<{ systems: SystemsRows; facts: SystemFacts }> {
  return supplementary(at, "overview_map_systems", async (db) => {
    const reads = createTopologyReads(db);
    const [systems, facts, serverRepos] = await Promise.all([
      reads.systems?.(at.projectId, at.current),
      reads.facts?.(at.projectId, at.current),
      mcpServerRepos(db, at.projectId),
    ]);
    return { systems: systems ?? NO_SYSTEMS, facts: { ...(facts ?? NO_FACTS), serverRepos } };
  }).catch((error: unknown) => {
    log.warn({ event: "overview_map_systems_failed", error: String(error) });
    return { systems: NO_SYSTEMS, facts: NO_FACTS };
  });
}

const NO_SYSTEMS: SystemsRows = { providers: [], providerCalls: [], clients: [] };
const NO_FACTS: SystemFacts = { repos: new Map(), evals: new Map(), costByProvider: new Map() };
