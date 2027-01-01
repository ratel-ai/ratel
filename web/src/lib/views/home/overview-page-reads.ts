import { cache } from "react";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { timed } from "@/lib/contracts/timing-spans";
import {
  loadAlerts,
  loadAttention,
  loadBase,
  loadContext,
  loadCostSplit,
  loadDashboards,
  loadHealth,
  loadMetrics,
  loadTasks,
  loadTopology,
  type OverviewAt,
  overviewAt,
  readSharedHealth,
  readSharedTraces,
  type SharedReads,
  unpricedCallsOf,
} from "@/lib/views/home/focused-load";
import type { OverviewWindow } from "@/lib/views/home/overview-model";
import type { OverviewWidgetId } from "@/lib/views/overview-layout/domain/layout";
import { pageLayout, setupFor } from "@/lib/views/overview-layout/readers";

/**
 * The Overview page's reads, each once per request (`cache`, keyed by the project id and the
 * window). Each section of the page calls the ones it needs and waits for nothing else; a read
 * that several sections call, like the window's runs or Agent health's reading, runs once.
 */

/** The request's clock: every read of one request measures the same window. */
export const requestNow = cache(() => new Date());

/** The person's layout of the Overview. */
export const getOverviewLayout = cache((projectId: string) =>
  timed("overview.layout", () => pageLayout(projectId)),
);

/** The signed-in person has the agents on: the Overview's setup. */
export const getOverviewSetup = cache((projectId: string) => setupFor(projectId));

/** Where the page reads: one object per request, which keys the shared reads below. */
const atFor = cache(async (projectId: string, window: OverviewWindow): Promise<OverviewAt> => {
  const { project, organization } = await requireProjectScope(projectId);
  return overviewAt({ project, organization, content: "allowed", window, now: requestNow() });
});

const tracesFor = cache((at: OverviewAt) => readSharedTraces(at));
const healthFor = cache((at: OverviewAt) => readSharedHealth(at));

function sharedFor(at: OverviewAt): SharedReads {
  return { traces: () => tracesFor(at), health: () => healthFor(at) };
}

/** A section's read, once per request and timed on its own (`overview.<name>` in APM). */
function perRequest<T>(name: string, load: (at: OverviewAt, projectId: string) => Promise<T>) {
  return cache(async (projectId: string, window: OverviewWindow) =>
    timed(`overview.${name}`, async () => load(await atFor(projectId, window), projectId)),
  );
}

export const getOverviewBase = perRequest("base", loadBase);
export const getOverviewMetrics = perRequest("metrics", (at) => loadMetrics(at, sharedFor(at)));
export const getOverviewTopology = perRequest("topology", loadTopology);
export const getOverviewHealth = perRequest("health", (at) => loadHealth(at, sharedFor(at)));
export const getOverviewAttention = perRequest("attention", (at) =>
  loadAttention(at, sharedFor(at)),
);
// With the setup, the rules added this week stay in view under the firing ones.
export const getOverviewAlerts = perRequest("alerts", async (at, projectId) =>
  loadAlerts(at, { recentAlerts: await getOverviewSetup(projectId) }),
);
export const getOverviewTasks = perRequest("tasks", loadTasks);
export const getOverviewDashboards = perRequest("dashboards", async (at, projectId) =>
  loadDashboards(at, (await getOverviewLayout(projectId)).layout),
);
export const getOverviewContext = perRequest("context", loadContext);
/** The Spend panel's own: read only when the Panel is open, beside its context. */
export const getOverviewSpend = perRequest("spend", async (at) => {
  const [traces, split] = await Promise.all([tracesFor(at), loadCostSplit(at)]);
  return { split, unpricedCalls: unpricedCallsOf(traces) };
});

/** The widgets with a read of their own: the agent's block is the agent's panel. */
export type ReadWidgetId = Exclude<OverviewWidgetId, "agent">;

/** Each widget's own read. */
export const WIDGET_READS = {
  metrics: getOverviewMetrics,
  topology: getOverviewTopology,
  health: getOverviewHealth,
  attention: getOverviewAttention,
  alerts: getOverviewAlerts,
  tasks: getOverviewTasks,
} satisfies Record<ReadWidgetId, unknown>;

/**
 * Starts the reads of the widgets the layout shows, so none waits for the section above it to
 * render first. Each section still awaits its own; a failure surfaces there, not here.
 */
export function preloadOverview(
  projectId: string,
  window: OverviewWindow,
  widgets: readonly ReadWidgetId[],
  { context }: { context: boolean },
): void {
  const reads: Promise<unknown>[] = [
    getOverviewBase(projectId, window),
    getOverviewDashboards(projectId, window),
    ...widgets.map((id) => WIDGET_READS[id](projectId, window)),
    ...(context
      ? [getOverviewContext(projectId, window), getOverviewSpend(projectId, window)]
      : []),
  ];
  for (const read of reads) read.catch(() => {});
}
