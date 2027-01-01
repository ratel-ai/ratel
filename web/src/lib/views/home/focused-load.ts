import { projectRoot } from "@/lib/console/navigation";
import type { CostSplit } from "@/lib/ingest/cost-split";
import type { DailyAggregateRow } from "@/lib/ingest/otlp/queries";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import type { RecentBurst } from "@/lib/readings/session-issues/bursts";
import type { ReadingCoverage } from "@/lib/readings/trace-signals/coverage";
import {
  type AgentHealthPlanLimits,
  agentHealthHref,
  applyPlanLimits,
  type HealthPageModel,
  healthReadiness,
  parseWindowDays,
  type WindowDays,
} from "@/lib/readings/trace-signals/view";
import {
  buildDashboardModel,
  buildSuggestions,
  type PromptCacheUse,
  promptCacheUse,
  type Suggestion,
} from "@/lib/synthesis/dashboard";
import type { RqlContentAccess } from "@/lib/synthesis/rql/compile";
import type {
  TraceAggregateSummary,
  TraceDailyAggregate,
  TracesIngestDiagnostics,
} from "@/lib/synthesis/traces/queries";
import { resolveTraceListView } from "@/lib/synthesis/traces/view";
import type { AddedAlertRule, AlertingRule, AlertRuleCounts } from "@/lib/views/alerts/types";
import { pageGap } from "@/lib/views/health/data-gaps-model";
import { type IssueCategory, issueCategories } from "@/lib/views/health/issue-categories";
import { loadTaskEconomics } from "@/lib/views/health/task-economics/load";
import type { TaskEconomicsReport } from "@/lib/views/health/task-economics/model";
import { alertsWidget, type FocusedAlerts } from "@/lib/views/home/alerting";
import type { Attention } from "@/lib/views/home/attention";
import {
  type DashboardItems,
  type DashboardItemsRange,
  readDashboardItems,
} from "@/lib/views/home/dashboard-items";
import {
  type FixesSlice,
  type IntentsRead,
  intentsGlance,
  READ_FAILED,
  type TasksRead,
  tasksGlance,
} from "@/lib/views/home/glance";
import {
  firstTryTile,
  type OverviewDaily,
  type OverviewHealth,
  type OverviewProject,
  type OverviewSdk,
  overviewAttention,
  overviewDaily,
  overviewSdk,
} from "@/lib/views/home/load";
import type { NeedsYou, NeedsYouLoader } from "@/lib/views/home/needs-you";
import {
  buildContextSplit,
  type ContextSplit,
  dailyCounts,
  type OverviewWindow,
  overviewRangeParam,
  previousWindow,
} from "@/lib/views/home/overview-model";
import {
  latestEventAt,
  newest,
  type OverviewReadScope,
  readAddedAlerts,
  readAlerting,
  readAlertRuleCounts,
  readBursts,
  readCostSplit,
  readDailyAggregates,
  readDailyTraces,
  readFixes,
  readHealth,
  readIntentsGlance,
  readPendingRewrites,
  readPreviousTraces,
  readPromptCache,
  readSdkDays,
  readSdkLatestAt,
  readSdkPrevious,
  readTasksGlance,
  readTelemetry,
  readTopologyMap,
  readTraces,
  type SdkActivity,
  type SdkDay,
} from "@/lib/views/home/overview-reads";
import {
  type DashboardItemId,
  DEFAULT_LAYOUT,
  isDashboardItem,
  type OverviewLayout,
  visibleWidgets,
} from "@/lib/views/overview-layout/domain/layout";
import type { Topology } from "@/lib/views/project-entities/topology";

/**
 * The recap Overview's reads: when telemetry last arrived, and what the widgets
 * a person keeps need. A removed widget reads nothing. Each read degrades on its own, and one that
 * several widgets share runs once. The context Panel's read runs only when the Panel is asked for.
 */

export type LimitOrganization = Parameters<typeof getAgentHealthLimits>[0] &
  OverviewReadScope["organization"];

export type HealthCard =
  | {
      kind: "score";
      score: NonNullable<HealthPageModel["score"]>;
      early: boolean;
      /** Set while the reading covers a small part of the runs: the gauge then gives no verdict. */
      lowCoverage?: ReadingCoverage;
      /** Read below the usual floor (`LOW_CONFIDENCE_FLOOR`): a first look, which claims no change. */
      lowConfidence: HealthPageModel["lowConfidence"] | null;
      /** The points each level of the score costs. */
      lost: readonly Pick<IssueCategory, "level" | "label" | "lost">[];
    }
  | {
      kind: "state";
      reason: NoScoreReason;
      line: string;
      /** How far the turns are, where more of them give a score. */
      progress: { turns: number; floor: number } | null;
    };

/** Why there is no score. More traces alone resolve only `no_turns` and `too_few`. */
export type NoScoreReason =
  | "failed"
  | "no_turns"
  | "too_few"
  | "first_reading"
  | "no_tool_calls"
  | "no_runs"
  | "mixed_runs"
  | "no_score";

/** The project's traces against the window: none ever, only before it, or in it. */
export type TracesSeen = "none" | "before" | "in_window";

export interface FocusedHealth {
  href: string;
  /** The Agent health window, which the plan may cap below the Overview's. */
  windowDays: WindowDays;
  card: HealthCard;
}

/**
 * Successful tasks: Agent health's four task numbers over its window, from the same loader, so
 * the two never disagree (ADR 0038).
 */
export interface FocusedTasks {
  href: string;
  /** The Agent health window, which the plan may cap below the Overview's. */
  windowDays: WindowDays;
  totals: TaskEconomicsReport["totals"];
  change: TaskEconomicsReport["change"];
}

/** What the stat row draws from (`focusedStats`). */
export interface MetricsData {
  root: string;
  window: OverviewWindow;
  rangeParam: `${OverviewWindow}d`;
  traces: TraceAggregateSummary;
  /** Null without a comparison: no change figures. */
  previous: TraceAggregateSummary | null;
  /** Runs per day across the window, oldest first. */
  series: number[];
  /** The other stats' days; every day null when they could not be read. */
  daily: OverviewDaily;
  /** Null when it could not be read. */
  sdk: OverviewSdk | null;
  /** Read only for a project without runs. */
  health: OverviewHealth | null;
}

export interface FocusedAttention extends Attention {
  healthHref: string;
  /** Some of what it checks could not be read: an empty list is then not "nothing". */
  partial: boolean;
  /** What an empty list means. */
  state: AttentionState;
}

/**
 * `clear`: checked, and nothing needs a person. `collecting`: Agent health is still locked
 * (`healthUnlock`), so its issues wait for it. `early`: Agent health is open but has no whole
 * reading to say "nothing" from. `no_data`: nothing arrived in the window. `locked`: the plan
 * hides the issues there are.
 */
export type AttentionState = "clear" | "collecting" | "early" | "no_data" | "locked";

export interface FocusedOverviewContext {
  split: ContextSplit | null;
  suggestions: Suggestion[];
  promptCache: PromptCacheUse | null;
}

export type { FocusedAlerts };

/** A widget whose read failed. */
export type Failed = "failed";

export interface FocusedOverviewData {
  project: OverviewProject;
  root: string;
  window: OverviewWindow;
  rangeParam: `${OverviewWindow}d`;
  lastEventAt: Date | null;
  /** Whether both telemetry reads came back: without them, "no data yet" is not known. */
  telemetryRead: boolean;
  /** False only when nothing has ever arrived: the page is the setup guide. */
  hasTelemetry: boolean;
  /** Null when it could not be read. */
  tracesSeen: TracesSeen | null;
  layout: OverviewLayout;
  /** Each widget is null when it is removed. */
  metrics: MetricsData | Failed | null;
  topology: Topology | Failed | null;
  health: FocusedHealth | null;
  attention: FocusedAttention | null;
  alerts: FocusedAlerts | Failed | null;
  /** Offered only while `sentimentAnalysis` is on. */
  tasks: FocusedTasks | Failed | null;
  /** The agent's cards for the viewer, for the panel above the grid; null without a loader. */
  needs_you: NeedsYou | Failed | null;
  /** The dashboard widgets on the Overview, by entry. Null when there is none. */
  dashboards: DashboardItems | Failed | null;
  /** Null unless the Panel is open and its read came back. */
  context: FocusedOverviewContext | null;
  /** What the spend paid for. Null unless it was asked for with the metrics. */
  costSplit?: CostSplit | Failed | null;
}

/** Each read, replaceable in tests. All of them may throw. */
export interface FocusedReads {
  telemetry: (at: OverviewReadScope) => Promise<TracesIngestDiagnostics>;
  sdkLatestAt: (at: OverviewReadScope) => Promise<Date | null>;
  traces: (at: OverviewReadScope) => Promise<TraceAggregateSummary>;
  previous: (at: OverviewReadScope) => Promise<TraceAggregateSummary>;
  dailyTraces: (at: OverviewReadScope) => Promise<TraceDailyAggregate[]>;
  sdkDays: (at: OverviewReadScope) => Promise<SdkDay[]>;
  sdkPrevious: (at: OverviewReadScope) => Promise<SdkActivity>;
  health: (
    at: OverviewReadScope,
    windowDays: WindowDays,
    limits: AgentHealthPlanLimits,
  ) => Promise<HealthPageModel>;
  topology: (at: OverviewReadScope) => Promise<Topology>;
  /** Task economics over Agent health's window; left out, Successful tasks does not load. */
  taskEconomics?: (at: OverviewReadScope, windowDays: WindowDays) => Promise<TaskEconomicsReport>;
  fixes: (at: OverviewReadScope) => Promise<FixesSlice>;
  pendingRewrites: (at: OverviewReadScope) => Promise<number>;
  /** The day's error bursts, behind `sessionIssues`; left out, none are read. */
  bursts?: (at: OverviewReadScope) => Promise<readonly RecentBurst[]>;
  intents: (at: OverviewReadScope) => Promise<IntentsRead | null>;
  tasks: (at: OverviewReadScope) => Promise<TasksRead | null>;
  dailyAggregates: (at: OverviewReadScope) => Promise<DailyAggregateRow[]>;
  alerting: (at: OverviewReadScope) => Promise<AlertingRule[]>;
  /** The rules added since `since` that do not alert now. */
  addedAlerts: (at: OverviewReadScope, since: Date) => Promise<AddedAlertRule[]>;
  /** Read only when no rule alerts. */
  alertRules: (at: OverviewReadScope) => Promise<AlertRuleCounts>;
  dashboards: (
    at: OverviewReadScope,
    ids: readonly DashboardItemId[],
    range: DashboardItemsRange,
  ) => Promise<DashboardItems>;
  context: (at: OverviewReadScope, days: readonly string[]) => Promise<FocusedOverviewContext>;
  costSplit: (at: OverviewReadScope) => Promise<CostSplit>;
}

/** How far back the Alerts widget keeps a rule just added in view (`recentAlerts`). */
const ADDED_ALERTS_DAYS = 7;

/** A failed read, which is never the same as an empty one. */
const FAILED = Symbol("failed");
export type Read<T> = T | typeof FAILED;

/** What every section of the Overview needs: the project, its window and whether telemetry arrived. */
export type FocusedOverviewBase = Pick<
  FocusedOverviewData,
  | "project"
  | "root"
  | "window"
  | "rangeParam"
  | "lastEventAt"
  | "telemetryRead"
  | "hasTelemetry"
  | "tracesSeen"
>;

export type FocusedOverviewParams = {
  /** What the reader may read of captured text, in a dashboard widget. */
  content: RqlContentAccess;
  project: OverviewProject;
  organization: LimitOrganization;
  window: OverviewWindow;
  /** The person's layout: only its visible widgets are read. */
  layout?: OverviewLayout;
  /** The context Panel is open. */
  contextOpen?: boolean;
  /** Read the cost split with the metrics: the page reads it only for the open Panel. */
  costSplit?: boolean;
  now?: Date;
  reads?: FocusedReads;
  limits?: AgentHealthPlanLimits;
  /** Another database than the pool's, in tests. */
  db?: OverviewReadScope["db"];
  /** The viewer's cards; absent (not a project member), Needs you reads nothing. */
  needsYou?: NeedsYouLoader;
  /**
   * With the agents on: the Alerts widget also lists the rules added this week that do not fire, so a
   * rule an accepted card made stays in view.
   */
  recentAlerts?: boolean;
};

/** Where the Overview reads: the project, its window and the reads to use. One per request. */
export interface OverviewAt {
  project: OverviewProject;
  window: OverviewWindow;
  rangeParam: `${OverviewWindow}d`;
  range: ReturnType<typeof resolveTraceListView>["range"];
  windowDays: WindowDays;
  limits: AgentHealthPlanLimits;
  scope: OverviewReadScope;
  reads: FocusedReads;
}

export function overviewAt({
  project,
  organization,
  content,
  window,
  now = new Date(),
  reads = FOCUSED_READS,
  limits = getAgentHealthLimits(organization),
  db,
}: Omit<
  FocusedOverviewParams,
  "layout" | "contextOpen" | "costSplit" | "needsYou" | "recentAlerts"
>): OverviewAt {
  const { range } = resolveTraceListView({ range: overviewRangeParam(window) }, now);
  return {
    project,
    window,
    rangeParam: overviewRangeParam(window),
    range,
    windowDays: parseWindowDays(String(window), limits.agentHealthWindowDays),
    limits,
    scope: {
      projectId: project.id,
      organization,
      content,
      current: { since: range.since, until: range.until },
      before: previousWindow(range, window, now),
      now,
      db,
    },
    reads,
  };
}

/** One read, degraded to `FAILED` (logged and reported) when it throws. */
function read<K extends keyof FocusedReads, T>(
  at: OverviewAt,
  name: K,
  load: (run: FocusedReads[K]) => Promise<T>,
): Promise<Read<T>> {
  return loadOrFallback<Read<T>>({
    operation: `overview_focused_${name}`,
    distinctId: `project:${at.project.id}`,
    fallback: FAILED,
    load: () => load(at.reads[name]),
  });
}

/** The window's runs: Metrics and Needs attention both read them. */
export function readSharedTraces(at: OverviewAt): Promise<Read<TraceAggregateSummary>> {
  return read(at, "traces", (run) => run(at.scope));
}

/** The runs' calls with no price; 0 when the runs could not be read. */
export function unpricedCallsOf(traces: Read<TraceAggregateSummary>): number {
  return traces === FAILED ? 0 : (traces.unpricedCalls ?? 0);
}

/** Agent health's reading under the plan: the Health score, Needs attention and Metrics read it. */
export async function readSharedHealth(at: OverviewAt): Promise<Read<HealthPageModel>> {
  const model = await read(at, "health", (run) => run(at.scope, at.windowDays, at.limits));
  return model === FAILED ? FAILED : applyPlanLimits(model, at.limits);
}

/**
 * The reads several widgets share. The page gives each its own `cache()` per request
 * (`overview-page-reads`); outside a render, `sharedReads` runs each once for its caller.
 */
export interface SharedReads {
  traces: () => Promise<Read<TraceAggregateSummary>>;
  health: () => Promise<Read<HealthPageModel>>;
}

/** Shared reads for one caller outside a render (MCP, tests): each runs once, when first asked. */
export function sharedReads(at: OverviewAt): SharedReads {
  let traces: Promise<Read<TraceAggregateSummary>> | undefined;
  let health: Promise<Read<HealthPageModel>> | undefined;
  return {
    traces: () => {
      traces ??= readSharedTraces(at);
      return traces;
    },
    health: () => {
      health ??= readSharedHealth(at);
      return health;
    },
  };
}

/** The whole Overview at once, for a reader that wants every section (MCP). */
export async function loadFocusedOverview({
  layout = DEFAULT_LAYOUT,
  contextOpen = false,
  costSplit: withCostSplit = false,
  needsYou,
  recentAlerts = false,
  ...params
}: FocusedOverviewParams): Promise<FocusedOverviewData> {
  const at = overviewAt(params);
  const shared = sharedReads(at);
  const widgets = new Set(visibleWidgets(layout).map(({ id }) => id));
  // A removed widget reads nothing.
  const ifVisible = <T>(id: OverviewLayout[number]["id"], load: () => Promise<T>) =>
    widgets.has(id) ? load() : null;
  const [
    base,
    metrics,
    topology,
    health,
    attention,
    alerts,
    tasks,
    needs_you,
    dashboards,
    context,
    costSplit,
  ] = await Promise.all([
    loadBase(at),
    ifVisible("metrics", () => loadMetrics(at, shared)),
    ifVisible("topology", () => loadTopology(at)),
    ifVisible("health", () => loadHealth(at, shared)),
    ifVisible("attention", () => loadAttention(at, shared)),
    ifVisible("alerts", () => loadAlerts(at, { recentAlerts })),
    ifVisible("tasks", () => loadTasks(at)),
    // The cards are no widget: the panel above the grid shows them (plan decision overview-agent-panel).
    needsYou ? readNeedsYou(at.project.id, needsYou) : null,
    loadDashboards(at, layout),
    contextOpen ? loadContext(at) : null,
    withCostSplit ? ifVisible("metrics", () => loadCostSplit(at)) : null,
  ]);
  return {
    ...base,
    layout,
    metrics,
    topology,
    health,
    attention,
    alerts,
    tasks,
    needs_you,
    dashboards,
    context,
    costSplit,
  };
}

/** When telemetry last arrived, and whether any did: every section needs it. */
export async function loadBase(at: OverviewAt): Promise<FocusedOverviewBase> {
  const [telemetry, sdkLatestAt] = await Promise.all([
    read(at, "telemetry", (run) => run(at.scope)),
    read(at, "sdkLatestAt", (run) => run(at.scope)),
  ]);
  const lastEventAt = newest(
    telemetry === FAILED ? null : latestEventAt(telemetry),
    sdkLatestAt === FAILED ? null : sdkLatestAt,
  );
  const telemetryRead = telemetry !== FAILED && sdkLatestAt !== FAILED;
  return {
    project: at.project,
    root: projectRoot(at.project.id),
    window: at.window,
    rangeParam: at.rangeParam,
    lastEventAt,
    telemetryRead,
    hasTelemetry: !telemetryRead || lastEventAt !== null,
    tracesSeen: telemetry === FAILED ? null : tracesSeen(telemetry, at.range.since),
  };
}

export async function loadMetrics(
  at: OverviewAt,
  shared: SharedReads,
): Promise<MetricsData | Failed> {
  const [traces, previous, dailyTraces, sdkDays, sdkPrevious] = await Promise.all([
    shared.traces(),
    read(at, "previous", (run) => run(at.scope)),
    read(at, "dailyTraces", (run) => run(at.scope)),
    read(at, "sdkDays", (run) => run(at.scope)),
    read(at, "sdkPrevious", (run) => run(at.scope)),
  ]);
  if (traces === FAILED) return "failed";
  const rows = {
    traces,
    dailyTraces: orNull(dailyTraces),
    sdkDays: orNull(sdkDays),
    sdkPrevious: orNull(sdkPrevious),
  };
  const sdk = overviewSdk(rows, at.range.days);
  // Only the numbers of a project without runs show the first try tile. The gauge and Needs
  // attention are Agent health's reading, opened by its own rule (`healthUnlock`); the numbers
  // keep the usual floor.
  const health = sdk && traces.count === 0 ? await shared.health() : FAILED;
  const model = health === FAILED ? FAILED : withoutLowConfidence(health);
  return {
    root: projectRoot(at.project.id),
    window: at.window,
    rangeParam: at.rangeParam,
    traces,
    previous: orNull(previous),
    series: dailyCounts(traces.volume, at.range.days),
    daily: overviewDaily(rows, at.range.days),
    sdk,
    health:
      model === FAILED
        ? null
        : {
            href: agentHealthHref(at.project.id, at.windowDays),
            windowDays: at.windowDays,
            firstTry: firstTryTile(model),
          },
  };
}

export async function loadTopology(at: OverviewAt): Promise<Topology | Failed> {
  const topology = await read(at, "topology", (run) => run(at.scope));
  return topology === FAILED ? "failed" : topology;
}

export async function loadHealth(at: OverviewAt, shared: SharedReads): Promise<FocusedHealth> {
  return {
    href: agentHealthHref(at.project.id, at.windowDays),
    windowDays: at.windowDays,
    card: healthCard(orNull(await shared.health())),
  };
}

/** Successful tasks over Agent health's window, as Agent health reads them. */
export async function loadTasks(at: OverviewAt): Promise<FocusedTasks | Failed> {
  const report = await read(at, "taskEconomics", (run) =>
    run ? run(at.scope, at.windowDays) : Promise.reject(new Error("no task economics read")),
  );
  if (report === FAILED) return "failed";
  return {
    href: agentHealthHref(at.project.id, at.windowDays),
    windowDays: at.windowDays,
    totals: report.totals,
    change: report.change,
  };
}

export async function loadAlerts(
  at: OverviewAt,
  { recentAlerts = false }: { recentAlerts?: boolean } = {},
): Promise<FocusedAlerts | Failed> {
  const since = new Date(at.scope.now.getTime() - ADDED_ALERTS_DAYS * 86_400_000);
  const [rules, added] = await Promise.all([
    read(at, "alerting", (run) => run(at.scope)),
    recentAlerts ? read(at, "addedAlerts", (run) => run(at.scope, since)) : null,
  ]);
  if (rules === FAILED) return "failed";
  const counts = rules.length > 0 ? null : await read(at, "alertRules", (run) => run(at.scope));
  // A failed read of the added rules leaves them out: the firing ones are what the widget is for.
  const shown = added === null ? undefined : added === FAILED ? [] : added;
  return alertsWidget(at.project.id, rules, counts === FAILED ? null : counts, at.scope.now, shown);
}

export async function loadAttention(
  at: OverviewAt,
  shared: SharedReads,
): Promise<FocusedAttention> {
  const fixesRead = read(at, "fixes", (run) => run(at.scope));
  const [traces, health, fixes, pendingRewrites, intents, tasks, aggregates] = await Promise.all([
    shared.traces(),
    shared.health(),
    fixesRead,
    // Fixes counts them, when it could be read.
    fixesRead.then((fixes) =>
      fixes === FAILED ? read(at, "pendingRewrites", (run) => run(at.scope)) : 0,
    ),
    read(at, "intents", (run) => run(at.scope)),
    read(at, "tasks", (run) => run(at.scope)),
    read(at, "dailyAggregates", (run) => run(at.scope)),
  ]);
  // A failed read drops the row, never the list; it does not make the list partial.
  const bursts = at.reads.bursts
    ? await read(at, "bursts", (run) => (run ? run(at.scope) : Promise.resolve([])))
    : [];
  const { project, window, windowDays, range } = at;
  const dashboard = buildDashboardModel(aggregates === FAILED ? [] : aggregates, [...range.days]);
  const attention = overviewAttention({
    bursts: bursts === FAILED ? [] : bursts,
    projectId: project.id,
    window,
    traces: orNull(traces),
    // Unread is not locked: the list says it is partial instead of showing progress.
    health: orNull(health),
    healthWindow: windowDays,
    fixes: orNull(fixes),
    pendingRewrites: orNull(pendingRewrites),
    tasks: tasksGlance(project.id, tasks === FAILED ? READ_FAILED : tasks),
    unanswered: intentsGlance(project.id, intents === FAILED ? READ_FAILED : intents).unanswered,
    contextSuggestions: buildSuggestions(dashboard),
    contextSplit: buildContextSplit(dashboard),
  });
  return {
    ...attention,
    healthHref: agentHealthHref(project.id, windowDays),
    partial: [traces, health, pendingRewrites, intents, tasks, aggregates].includes(FAILED),
    state: attentionState(
      attention,
      health === FAILED ? null : health,
      (traces !== FAILED && traces.count > 0) || (aggregates !== FAILED && aggregates.length > 0),
    ),
  };
}

/** The dashboard widgets on the Overview, by entry. Null when the layout has none. */
export async function loadDashboards(
  at: OverviewAt,
  layout: OverviewLayout,
): Promise<DashboardItems | Failed | null> {
  const items = visibleWidgets(layout)
    .map(({ id }) => id)
    .filter(isDashboardItem);
  if (items.length === 0) return null;
  const { preset, from, to } = at.range;
  const dashboards = await read(at, "dashboards", (run) =>
    run(at.scope, items, { preset: preset === "custom" ? at.rangeParam : preset, from, to }),
  );
  return dashboards === FAILED ? "failed" : dashboards;
}

/** The context Panel's split and suggestions; null when they could not be read. */
export async function loadContext(at: OverviewAt): Promise<FocusedOverviewContext | null> {
  const context = await read(at, "context", (run) => run(at.scope, at.range.days));
  return context === FAILED ? null : context;
}

/** What the window's spend paid for: its parts add up to the metrics' spend. */
export async function loadCostSplit(at: OverviewAt): Promise<CostSplit | Failed> {
  const split = await read(at, "costSplit", (run) => run(at.scope));
  return split === FAILED ? "failed" : split;
}

/** The viewer's cards for the agent panel; a failed read is "failed", never an empty list. */
export async function readNeedsYou(
  projectId: string,
  load: NeedsYouLoader,
): Promise<NeedsYou | Failed> {
  const cards = await loadOrFallback<NeedsYou | typeof FAILED>({
    operation: "overview_focused_needs_you",
    distinctId: `project:${projectId}`,
    fallback: FAILED,
    load,
  });
  return cards === FAILED ? "failed" : cards;
}

/**
 * The reading by the usual floor, from one that may show a small project's numbers early
 * (`LOW_CONFIDENCE_FLOOR`): the same issues, and not ready until its turns reach the floor. The low
 * floor changes nothing else that the Overview reads, so this costs no second read.
 */
export function withoutLowConfidence(model: HealthPageModel): HealthPageModel {
  if (!model.lowConfidence) return model;
  const { lowConfidence, ...usual } = model;
  return { ...usual, floor: lowConfidence.firmsUpAt };
}

/** The score as Agent health shows it, or in one line why there is none. Null: the read failed. */
export function healthCard(model: HealthPageModel | null): HealthCard {
  if (!model) return state("failed", "The Health score did not load.");
  const ready = healthReadiness(model) === "ready";
  if (ready && (model.computedAt === null || model.emptyEarlyReading))
    return state("first_reading", "Your first reading is being built.");
  if (ready) {
    const gap = pageGap(model);
    if (gap === "no_tool_calls")
      return state("no_tool_calls", "No score yet: no tool calls are recorded.");
    if (gap === "mixed_runs")
      return state("mixed_runs", "No score yet: runs are mixed together without turn ids.");
    if (!model.score) return state("no_score", "This reading has no score.");
    return {
      kind: "score",
      score: model.score,
      early: !!model.earlyReading,
      ...(model.coverage?.low ? { lowCoverage: model.coverage } : {}),
      lowConfidence: model.lowConfidence ?? null,
      lost: issueCategories([], model.score).map(({ level, label, lost }) => ({
        level,
        label,
        lost,
      })),
    };
  }
  if (model.turns > 0)
    return state("too_few", `Too few turns: ${model.turns} of the ${model.floor} a score needs.`, {
      turns: model.turns,
      floor: model.floor,
    });
  if (model.waitingOn === "tool_spans" && model.runSpans)
    return state("no_runs", "Collecting: no run span or tool call has arrived yet.");
  if (model.waitingOn === "tool_spans")
    return state("no_tool_calls", "Collecting: no tool calls have arrived yet.");
  return state("no_turns", "Collecting: no turns in this window yet.", {
    turns: 0,
    floor: model.floor,
  });
}

/** By the newest span: no read of its own. */
export function tracesSeen(
  { hasSpans, latestSpanAt }: Pick<TracesIngestDiagnostics, "hasSpans" | "latestSpanAt">,
  since: Date,
): TracesSeen {
  if (!hasSpans || latestSpanAt === null) return "none";
  return latestSpanAt < since ? "before" : "in_window";
}

/** The pool's reads. */
export const FOCUSED_READS: FocusedReads = {
  telemetry: readTelemetry,
  sdkLatestAt: readSdkLatestAt,
  traces: readTraces,
  previous: readPreviousTraces,
  dailyTraces: readDailyTraces,
  sdkDays: readSdkDays,
  sdkPrevious: readSdkPrevious,
  // The same reading as Agent health's.
  health: readHealth,
  topology: readTopologyMap,
  // The same loader as Agent health's task numbers.
  taskEconomics: (at, windowDays) =>
    loadTaskEconomics(at.projectId, windowDays, { now: at.now, ...(at.db ? { db: at.db } : {}) }),
  fixes: readFixes,
  pendingRewrites: readPendingRewrites,
  bursts: readBursts,
  intents: readIntentsGlance,
  tasks: readTasksGlance,
  dailyAggregates: readDailyAggregates,
  alerting: readAlerting,
  addedAlerts: readAddedAlerts,
  alertRules: readAlertRuleCounts,
  dashboards: readDashboardItems,
  costSplit: readCostSplit,
  context: async (at, days) => {
    const [daily, cache] = await Promise.all([readDailyAggregates(at), readPromptCache(at)]);
    const dashboard = buildDashboardModel(daily, [...days]);
    return {
      split: buildContextSplit(dashboard),
      suggestions: buildSuggestions(dashboard),
      promptCache: promptCacheUse(cache),
    };
  },
};

// — Helpers ——————————————————————————————————————————————————————————————————

function attentionState(
  attention: Attention,
  health: HealthPageModel | null,
  arrived: boolean,
): AttentionState {
  if (attention.items.length === 0 && attention.moreIssues > 0) return "locked";
  if (!arrived && (health?.turns ?? 0) === 0) return "no_data";
  if (attention.healthLock) return "collecting";
  const card = healthCard(health);
  return card.kind === "state" && card.reason !== "no_score" ? "early" : "clear";
}

function orNull<T>(value: Read<T>): T | null {
  return value === FAILED ? null : value;
}

function state(
  reason: NoScoreReason,
  line: string,
  progress: Extract<HealthCard, { kind: "state" }>["progress"] = null,
): HealthCard {
  return { kind: "state", reason, line, progress };
}
