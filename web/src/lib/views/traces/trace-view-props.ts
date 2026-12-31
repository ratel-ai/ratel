import {
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import type { ReadProfile } from "@/lib/readings/trace-signals/project-profile";
import { unifiedRunStatusEnabled } from "@/lib/readings/trace-signals/run-status-gate";
import { loadPayloadContentSafely } from "@/lib/synthesis/traces/payload-content";
import {
  getTraceSpansWithTruncation,
  listTraceLifecycleEvents,
} from "@/lib/synthesis/traces/queries";
import {
  type AgentSubtree,
  agentSubtrees,
  hasSubAgents,
} from "@/lib/synthesis/traces/v2/agent-rollup";
import { buildRunMetrics, type RunMetrics } from "@/lib/synthesis/traces/v2/run-metrics";
import { buildRunSummary } from "@/lib/synthesis/traces/v2/run-summary";
import { buildTraceWaterfall } from "@/lib/synthesis/traces/waterfall";
import { contentOptIn } from "@/lib/views/session-replay/runs";
import type { TraceTab, TraceViewProps } from "@/lib/views/traces/trace-view-types";

const TABS: ReadonlySet<string> = new Set([
  "timeline",
  "conversation",
  "run",
  "details",
  "ranking",
]);

export interface TraceViewPropsDeps {
  spans: (projectId: string, traceId: string) => ReturnType<typeof getTraceSpansWithTruncation>;
  lifecycle: (projectId: string, traceId: string) => ReturnType<typeof listTraceLifecycleEvents>;
  payload: (projectId: string, traceId: string) => ReturnType<typeof loadPayloadContentSafely>;
  /** The project's content setting (`session_replay_settings.read_content`). */
  readContent: (projectId: string) => Promise<boolean>;
}

const defaultDeps: TraceViewPropsDeps = {
  spans: (projectId, traceId) =>
    withStatementTimeout((db) => getTraceSpansWithTruncation(projectId, traceId, db), {
      operation: "trace_detail",
    }),
  lifecycle: (projectId, traceId) =>
    withStatementTimeout((db) => listTraceLifecycleEvents(projectId, traceId, db), {
      operation: "trace_lifecycle",
    }),
  payload: (projectId, traceId) => loadPayloadContentSafely(projectId, traceId, "trace_payload"),
  readContent: (projectId) =>
    withStatementTimeout((db) => contentOptIn(projectId, db), {
      operation: "trace_content_opt_in",
      timeoutMs: supplementaryReadTimeoutMs(),
    }),
};

/**
 * One run's full-trace props: its spans and lifecycle records, read under
 * the page's statement timeouts. Null when the project has no span of it.
 * The trace page (app/(app)/project/[projectId]/traces/[traceId]), the session
 * replay's Trace view and get_trace's MCP view read a run through this. The
 * run's `events.payload` content fills in what the spans do not carry (RC-393). A failed step's
 * message and stack trace are left out when the project's content setting is off or unreadable.
 */
export async function loadTraceViewProps(
  projectId: string,
  traceId: string,
  options: {
    listHref: string;
    compareHref: string;
    tab: string | undefined;
    spanId: string | null;
    /** What content the traces hold (ADR-0020), read by the caller for its reader; absent or null, as before. */
    profile?: ReadProfile | null;
    /**
     * The `unifiedRunStatus` switch, when the caller read it for the project's organization;
     * absent, it is read for the project alone.
     */
    unifiedRunStatus?: boolean;
  },
  deps: TraceViewPropsDeps = defaultDeps,
): Promise<TraceViewProps | null> {
  const id = traceId.toLowerCase();
  const [load, lifecycle, payload, unified, readContent] = await Promise.all([
    deps.spans(projectId, id),
    deps.lifecycle(projectId, id),
    deps.payload(projectId, id),
    options.unifiedRunStatus ?? unifiedRunStatusEnabled({ projectId }),
    loadOrFallback({
      operation: "trace_content_opt_in",
      distinctId: `project:${projectId}`,
      fallback: false,
      load: () => deps.readContent(projectId),
    }),
  ]);
  if (load.spans.length === 0) return null;
  const runtimeEventsEnabled = true;
  const summary = buildRunSummary(load.spans, 0, payload, { unifiedRunStatus: unified });
  const root = load.spans.find((span) => span.parentSpanId === null) ?? load.spans[0];
  return {
    projectId,
    traceId: id,
    title: summary.title,
    service: root?.serviceName ?? null,
    startedAt: summary.startedAt,
    status: summary.status,
    totals: summary.totals,
    waterfall: buildTraceWaterfall(load.spans, { readContent }),
    // AOBS-5: the run's agents with each subtree's totals, when it handed work to a sub-agent.
    agents: subAgentRows(agentSubtrees(load.spans)),
    // AOBS-7: how the run ran.
    runMetrics: shownRunMetrics(buildRunMetrics(load.spans)),
    truncated: load.truncated,
    payloadContent: payload?.view ?? null,
    lifecycle: lifecycle.map((event) => ({
      id: event.id,
      eventName: event.eventName,
      occurredAt: event.occurredAt.toISOString(),
      experimentName: event.experimentName,
      experimentArm: event.experimentArm,
      experimentRole: event.experimentRole,
      experimentAttrs: event.experimentAttrs,
    })),
    listHref: options.listHref,
    compareHref: options.compareHref,
    initialTab: initialTabOf(options.tab, !!options.profile),
    initialSpanId: options.spanId,
    runtimeEventsRoot: runtimeEventsEnabled
      ? `/project/${encodeURIComponent(projectId)}/runtime-events`
      : null,
    ...(options.profile ? { profile: options.profile } : {}),
  };
}

/** A run with no model call, no run attribute and no event has nothing to show. */
function shownRunMetrics(metrics: RunMetrics): RunMetrics | null {
  return metrics.empty ? null : metrics;
}

/** A run with only its main agent has nothing to break down: the header already has its totals. */
function subAgentRows(agents: AgentSubtree[]): AgentSubtree[] {
  return hasSubAgents(agents) ? agents : [];
}

/**
 * The tab the address asks for, or Timeline. `run` is Run steps' (ADR-0020): without a profile it
 * is no tab, as before #571, and reads as Timeline.
 */
export function initialTabOf(tab: string | undefined, hasProfile: boolean): TraceTab {
  if (!tab || !TABS.has(tab) || (tab === "run" && !hasProfile)) return "timeline";
  return tab as TraceTab;
}
