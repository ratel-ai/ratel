import { z } from "zod";
import { cardDtos } from "@/lib/agents/cards/dto";
import { memberCards } from "@/lib/agents/cards/list";
import { createDrizzleCardStore } from "@/lib/agents/cards/store";
import { memberSetupCard } from "@/lib/agents/cards/wiring";
import { GRID_COLUMNS } from "@/lib/console/grid/layout";
import { projectRoot } from "@/lib/console/navigation";
import { type CostSplit, roundCostSplit } from "@/lib/ingest/cost-split";
import { isProjectBound, type McpAuthContext, membershipFor } from "@/lib/mcp/auth";
import { invalidParams, McpOperationError, notFound } from "@/lib/mcp/errors";
import {
  type ContentAccessDeps,
  defaultContentAccessDeps,
  withheldMarker,
} from "@/lib/mcp/operations/content-access";
import { mcpActor } from "@/lib/mcp/operations/health";
import { rqlContent } from "@/lib/mcp/operations/monitoring/deps";
import { cappedResult, headline } from "@/lib/mcp/operations/monitoring/results";
import { projectScoped } from "@/lib/mcp/operations/params";
import { numbersView } from "@/lib/mcp/operations/task-economics";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { round, TruncationTracker } from "@/lib/mcp/serialize";
import { mcpClientName, UNKNOWN_CLIENT } from "@/lib/mcp/telemetry/session";
import { getDb } from "@/lib/platform/db/client";
import { checkAgentBudget } from "@/lib/platform/entitlements";
import type { Organization } from "@/lib/platform/organizations";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { getProjectById } from "@/lib/platform/projects/queries";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { sentimentAnalysisEnabled } from "@/lib/readings/trace-signals/outcomes/gate";
import { healthUnlockLine } from "@/lib/views/health/unlock";
import type { AttentionItem } from "@/lib/views/home/attention";
import {
  type FocusedAlerts,
  type FocusedAttention,
  type FocusedHealth,
  type FocusedOverviewData,
  type FocusedTasks,
  loadFocusedOverview,
  type MetricsData,
} from "@/lib/views/home/focused-load";
import { countedCards, type NeedsYou, type NeedsYouLoader } from "@/lib/views/home/needs-you";
import { DEFAULT_OVERVIEW_WINDOW, overviewRangeParam } from "@/lib/views/home/overview-model";
import {
  changeOverviewLayout,
  LAYOUT_REFUSALS,
  type LayoutChangeResult,
  type LayoutDeps,
  type LayoutHistoryEntry,
  type LayoutReader,
  type LayoutRefused,
  type LayoutSnapshot,
  readOverviewHistory,
  readOverviewLayout,
  restoreOverviewLayout,
  undoOverviewChange,
} from "@/lib/views/overview-layout/actions";
import { createDrizzleOverviewLayoutStore } from "@/lib/views/overview-layout/adapters/drizzle-store";
import { findDashboardWidget } from "@/lib/views/overview-layout/dashboard-widgets";
import {
  ALL_WIDGETS,
  dashboardItemId,
  isDashboardItem,
  type OfferedWidgets,
  OVERVIEW_WIDGETS,
  type OverviewLayout,
  type OverviewPlacement,
  type OverviewWidget,
  type OverviewWidgetId,
  offeredWidgets,
  onlyWidget,
  parseDashboardItem,
  placementTitle,
  visibleWidgets,
} from "@/lib/views/overview-layout/domain/layout";
import type { OverviewLayoutStore } from "@/lib/views/overview-layout/ports/store";
import type { Topology } from "@/lib/views/project-entities/topology";

/**
 * The Overview over MCP: `get_overview` reads what the person sees on the
 * web, through the page's own loader and layout, or one widget of it through the same loader, and
 * `change_overview_layout` arranges it through the web's own action. `list_overview_changes`,
 * `undo_overview_change` and `restore_overview_layout` are the web's History, Undo and Restore.
 * A later widget needs an entry in `WIDGET_DATA`, and no operation.
 */

export interface OverviewOperationDeps extends ContentAccessDeps {
  getProject: typeof getProjectById;
  getOrganization: (projectId: string) => Promise<Organization | null>;
  loadOverview: typeof loadFocusedOverview;
  layoutStore: () => OverviewLayoutStore;
  /** Every widget there is, which the parameter lists. A project may be offered fewer. */
  widgets: OfferedWidgets;
  offeredWidgets: (projectId: string, auth: McpAuthContext) => Promise<OfferedWidgets>;
  /** The caller's cards for Needs you; undefined for the Project Agent itself. */
  needsYou: (
    project: { id: string; organizationId: string },
    auth: McpAuthContext,
  ) => Promise<NeedsYouLoader | undefined>;
  dashboardWidget: LayoutDeps["dashboardWidget"];
  /** What an agent reads of each widget. */
  widgetData: Readonly<Record<OverviewWidgetId, WidgetData>>;
  restricted: () => Promise<boolean>;
  /** The MCP client's name, as it gave it; null when it gave none. */
  clientName: () => Promise<string | null>;
  now: () => Date;
}

/** `words`: false for an API key with no content access. */
type WidgetData = (data: FocusedOverviewData, words: boolean) => unknown;

/** What an agent reads of each widget: the same numbers as the page. Null when it is removed. */
export const WIDGET_DATA: Readonly<Record<OverviewWidgetId, WidgetData>> = {
  metrics: ({ metrics, costSplit }) => metrics && metricsView(metrics, costSplit ?? null),
  topology: ({ topology }) => topology && topologyView(topology),
  health: ({ health }) => health && healthView(health),
  attention: ({ attention, root }, words) => attention && attentionView(attention, root, words),
  alerts: ({ alerts }) => alerts && alertsView(alerts),
  // The agent's block holds the caller's cards.
  agent: ({ needs_you }, words) => needs_you && needsYouView(needs_you, words),
  // The same numbers as Agent health and get_task_economics, over Agent health's window.
  tasks: ({ tasks }) => tasks && tasksView(tasks),
};

export const defaultOverviewDeps: OverviewOperationDeps = {
  ...defaultContentAccessDeps,
  getProject: getProjectById,
  getOrganization: getOrganizationByProjectId,
  loadOverview: loadFocusedOverview,
  layoutStore: () => createDrizzleOverviewLayoutStore(getDb()),
  widgets: ALL_WIDGETS,
  offeredWidgets: async (projectId, auth) =>
    offeredWidgets(await setupForCaller(projectId, auth), {
      tasks: await tasksOfferedTo(projectId),
    }),
  needsYou: async (project, auth) => (needsYouFor(auth) ? mcpNeedsYou(project, auth) : undefined),
  dashboardWidget: (projectId, ref) => findDashboardWidget(projectId, ref),
  widgetData: WIDGET_DATA,
  restricted: isRestrictedBySupportSession,
  clientName: requestClientName,
  now: () => new Date(),
};

const CHANGES = ["move", "resize", "add", "remove", "reset"] as const;
const REVISION = z
  .string()
  .describe(
    "The revision of the layout that you read. If the layout changed after that, the call changes nothing.",
  );
const DASHBOARD_ID = z.string().max(100);
const WIDGET_ID = z.string().max(100);
const cell = (low: number, high: number) => z.number().int().min(low).max(high).optional();

export function overviewOperations(
  deps: OverviewOperationDeps = defaultOverviewDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "get_overview",
      domain: "observability",
      title: "Get the Overview",
      description:
        'Reads the Overview of a project as the signed-in person sees it: its widgets with their data, the dashboard widgets on it and the layout. Give widget, or dashboardId and widgetId, to read only that widget, also if it is removed. Without them, a removed widget has no data. With an API key, the layout is the default. Example: {"widget": "health", "range": "30d"}.',
      keywords: [
        "overview",
        "recap",
        "needs attention",
        "overview layout",
        "widgets",
        "one widget",
      ],
      scope: "project",
      mutates: false,
      contentAccess: "checked",
      params: z.object({
        ...projectScoped,
        // A string, so that an unknown name gets the refusal below, which lists the project's widgets.
        widget: z
          .string()
          .optional()
          .meta({ enum: deps.widgets.map(({ id }) => id) })
          .describe("The widget to read. Without it, the result is the whole Overview."),
        dashboardId: DASHBOARD_ID.optional().describe(
          "With widgetId: reads only that dashboard widget, also if it is not on the Overview. list_dashboards gives the IDs.",
        ),
        widgetId: WIDGET_ID.optional().describe("With dashboardId. get_dashboard gives the IDs."),
        range: z
          .enum(["7d", "30d"])
          .default(overviewRangeParam(DEFAULT_OVERVIEW_WINDOW))
          .describe("The window of the data: 7 days or 30 days. The Overview page shows 30 days."),
      }),
      async execute(ctx, params) {
        const { project, organization } = await requireOverview(deps, ctx.projectId);
        const alone = await onlyLayout(deps, project.id, params, ctx.auth);
        const saved = alone
          ? { layout: alone, revision: "", undo: null }
          : await savedLayout(project.id, layoutDeps(deps, ctx.auth));
        const { layout } = saved;
        const content = await rqlContent(ctx, deps);
        const words = content !== "withheld";
        const data = await load(
          deps,
          { project, organization },
          layout,
          params.range,
          ctx.auth,
          content,
        );
        const tracker = new TruncationTracker();
        const spend = spendHint(data);
        if (alone) {
          const [{ id }] = alone;
          return {
            data: {
              ...pageData(data, words),
              widget: id,
              ...(isDashboardItem(id)
                ? { dashboardWidgets: dashboardWidgetsView(data, tracker) }
                : { [id]: deps.widgetData[id](data, words) }),
              ...withheldMarker(words),
            },
            truncated: tracker.value,
            ...(spend ? { hint: spend } : {}),
          };
        }
        const removed = layout.filter((placed) => placed.removed).map(({ id }) => id);
        const hints = [
          removed.length > 0
            ? `These widgets are removed and have no data: ${removed.join(", ")}. Call get_overview with widget to read one. Call change_overview_layout with change "add" to add one again.`
            : null,
          spend,
        ].filter((hint): hint is string => hint !== null);
        return {
          data: {
            ...pageData(data, words),
            layout: {
              of:
                isProjectBound(ctx.auth) || (await deps.restricted())
                  ? ("default" as const)
                  : ("person" as const),
              ...snapshotView(saved),
            },
            ...Object.fromEntries(
              layout.flatMap(({ id }) =>
                isDashboardItem(id) ? [] : [[id, deps.widgetData[id](data, words)]],
              ),
            ),
            dashboardWidgets: dashboardWidgetsView(data, tracker),
            ...withheldMarker(words),
          },
          truncated: tracker.value,
          ...(hints.length > 0 ? { hint: hints.join(" ") } : {}),
        };
      },
    }),
    defineOperation({
      id: "list_overview_changes",
      personOnly: true,
      domain: "observability",
      title: "List the changes of the Overview layout",
      description:
        "Lists the last 25 changes of the signed-in person's Overview layout in one project, newest first. Each change has an ID, its time, where the person made it (web or an MCP client), what changed and the layout after it. The result has the revision that undo_overview_change and restore_overview_layout need. A person reads only their own changes. An API key has no changes.",
      keywords: ["overview history", "layout history", "undo", "restore layout", "who changed"],
      scope: "project",
      mutates: false,
      contentAccess: "none",
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        const { project } = await requireOverview(deps, ctx.projectId);
        const history = await readOverviewHistory(project.id, layoutDeps(deps, ctx.auth));
        if (!history.ok) throw refused(history);
        const { entries, snapshot } = history;
        return {
          data: {
            project: { id: project.id, name: project.name },
            href: projectRoot(project.id),
            layout: snapshotView(snapshot),
            changes: entries.map(changeView),
          },
        };
      },
    }),
  ];
}

export function overviewWriteOperations(
  deps: OverviewOperationDeps = defaultOverviewDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "change_overview_layout",
      personOnly: true,
      domain: "writes",
      title: "Change the Overview layout",
      description:
        'Changes the Overview layout of the signed-in person in one project. Other people keep their layouts. The grid has 12 columns. The widget is one of the Overview, or a dashboard widget: give dashboardId and widgetId. Call get_overview first to read the layout. An API key cannot change a layout. Example: {"change": "move", "widget": "attention", "x": 0, "y": 0}.',
      keywords: [
        "arrange overview",
        "move widget",
        "resize widget",
        "add widget",
        "remove widget",
        "reset layout",
      ],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        change: z
          .enum(CHANGES)
          .describe(
            "move needs a widget, x and y. resize needs a widget, w and h. add and remove need a widget. reset restores the default layout and needs no other parameter.",
          ),
        widget: z.enum(OVERVIEW_WIDGETS).optional().describe("The widget to change."),
        dashboardId: DASHBOARD_ID.optional().describe(
          "With widgetId, in place of widget: a dashboard widget. The Overview shows it as its dashboard has it now. add puts it at the bottom. list_dashboards gives the IDs.",
        ),
        widgetId: WIDGET_ID.optional().describe("With dashboardId. get_dashboard gives the IDs."),
        x: cell(0, 11).describe("The first column of the widget. Column 0 is the left column."),
        y: cell(0, 10_000).describe(
          "The first row of the widget. Row 0 is the top row. The other widgets make room.",
        ),
        w: cell(1, 12).describe("The width in columns. Each widget has a minimum width."),
        h: cell(1, 24).describe("The height in rows. Each widget has a minimum height."),
        revision: z
          .string()
          .optional()
          .describe(
            "The revision of the layout that you read. If the layout changed after that, the call changes nothing. Without it, the change applies to the latest layout.",
          ),
      }),
      async execute(ctx, params) {
        const overview = await requireOverview(deps, ctx.projectId);
        const changed = await changeOverviewLayout(
          overview.project.id,
          layoutChange(params),
          layoutDeps(deps, ctx.auth),
          params.revision ?? null,
        );
        return changedResult(changed);
      },
    }),
    defineOperation({
      id: "undo_overview_change",
      personOnly: true,
      domain: "writes",
      title: "Undo the latest change of the Overview layout",
      description:
        "Takes back the latest change of the signed-in person's Overview layout in one project that is not taken back yet. Call it again to go further back. The undo is a new change in the history, so nothing is lost. Call list_overview_changes or get_overview first to read the revision. An API key cannot undo.",
      keywords: ["undo layout", "take back", "revert overview"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({ ...projectScoped, revision: REVISION }),
      async execute(ctx, params) {
        const overview = await requireOverview(deps, ctx.projectId);
        const changed = await undoOverviewChange(
          overview.project.id,
          layoutDeps(deps, ctx.auth),
          params.revision,
        );
        return changedResult(changed);
      },
    }),
    defineOperation({
      id: "restore_overview_layout",
      personOnly: true,
      domain: "writes",
      title: "Restore an earlier Overview layout",
      description:
        "Restores the signed-in person's Overview layout in one project to the layout after one change in the history. The restore is a new change in the history, so nothing is lost. Call list_overview_changes first to read the change ID and the revision. An API key cannot restore.",
      keywords: ["restore layout", "go back", "earlier layout", "revert overview"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        changeId: z
          .number()
          .int()
          .min(1)
          .describe("The ID of the change, from list_overview_changes."),
        revision: REVISION,
      }),
      async execute(ctx, params) {
        const overview = await requireOverview(deps, ctx.projectId);
        const changed = await restoreOverviewLayout(
          overview.project.id,
          params.changeId,
          layoutDeps(deps, ctx.auth),
          params.revision,
        );
        return changedResult(changed);
      },
    }),
  ];
}

/** The MCP side of `LayoutReader`: dispatch has already authorized the project. */
export function mcpLayoutReader(
  auth: McpAuthContext,
  restricted: () => Promise<boolean>,
): LayoutDeps["reader"] {
  return async (projectId): Promise<LayoutReader> =>
    isProjectBound(auth)
      ? { kind: "api-key" }
      : {
          kind: "person",
          projectId,
          personId: auth.externalUserId,
          restricted: await restricted(),
        };
}

// — Helpers ——————————————————————————————————————————————————————————————————

/** Whether the caller has a Needs you: every caller but the Project Agent itself. */
function needsYouFor(auth: McpAuthContext): boolean {
  return auth.kind !== "project-agent";
}

/** The caller's cards, as the widget lists them. */
function mcpNeedsYou(
  { id: projectId, organizationId }: { id: string; organizationId: string },
  auth: McpAuthContext,
): NeedsYouLoader {
  return async () => {
    const actor = mcpActor(auth, projectId);
    const setup = memberSetupCard(
      async () => {
        const role = auth.kind === "oauth" ? membershipFor(auth, organizationId)?.role : null;
        return role ? { kind: "member", role } : null;
      },
      async () => false,
    );
    const [listed, organization] = await Promise.all([
      memberCards(createDrizzleCardStore(getDb()), projectId, actor, new Date(), () =>
        setup.read({ projectId, organizationId, actor, name: actor }),
      ),
      getOrganizationByProjectId(projectId),
    ]);
    // A project key has no person: only the organization's cap applies to it.
    const limit = organization
      ? await checkAgentBudget({
          organizationId: organization.id,
          userId: auth.kind === "oauth" ? actor : null,
        })
      : ({ allowed: true } as const);
    return { cards: await cardDtos(projectId, listed.cards), settings: listed.settings, limit };
  };
}

function layoutDeps(deps: OverviewOperationDeps, auth: McpAuthContext): LayoutDeps {
  return {
    reader: mcpLayoutReader(auth, deps.restricted),
    store: deps.layoutStore,
    offered: (projectId) => deps.offeredWidgets(projectId, auth),
    dashboardWidget: deps.dashboardWidget,
    source: async () => ({ kind: "mcp", client: await deps.clientName() }),
  };
}

async function requireOverview(deps: OverviewOperationDeps, projectId: string) {
  const [project, organization] = await Promise.all([
    deps.getProject(projectId),
    deps.getOrganization(projectId),
  ]);
  if (!project || !organization) throw notFound("project");
  return { project, organization };
}

function requireWidget(id: string, offered: OfferedWidgets): OverviewWidget {
  const widget = offered.find((candidate) => candidate.id === id);
  if (widget) return widget;
  const message = `The Overview has no widget with the name "${id.slice(0, 40)}". The widgets are: ${offered.map((one) => one.id).join(", ")}.`;
  throw invalidParams(message, [{ path: "widget", message: "Not a widget of this project." }]);
}

async function savedLayout(projectId: string, deps: LayoutDeps): Promise<LayoutSnapshot> {
  const read = await readOverviewLayout(projectId, deps);
  if (!read.ok) throw refused(read);
  return read;
}

const MAX_CLIENT_NAME = 60;

/** From the request's User-Agent: the server is stateless and sees no client name. */
async function requestClientName(): Promise<string | null> {
  const { headers } = await import("next/headers");
  const name = mcpClientName(await headers());
  return name === UNKNOWN_CLIENT ? null : name.slice(0, MAX_CLIENT_NAME);
}

/** The page's own loader: it reads only what the visible widgets of the layout need. */
async function load(
  deps: OverviewOperationDeps,
  { project, organization }: Awaited<ReturnType<typeof requireOverview>>,
  layout: OverviewLayout,
  range: "7d" | "30d",
  auth: McpAuthContext,
  content: Awaited<ReturnType<typeof rqlContent>>,
): Promise<FocusedOverviewData> {
  const [needsYou, setup] = await Promise.all([
    deps.needsYou(project, auth),
    // With the setup, the Alerts widget keeps the rules added this week in view, as on the page.
    deps
      .offeredWidgets(project.id, auth)
      .then((offered) => offered.some(({ id }) => id === "agent")),
  ]);
  return deps.loadOverview({
    ...(needsYou ? { needsYou } : {}),
    ...(setup ? { recentAlerts: true } : {}),
    project: { id: project.id, name: project.name, slug: project.slug, isDemo: project.isDemo },
    organization,
    content,
    window: range === "30d" ? 30 : 7,
    layout,
    costSplit: true,
    now: deps.now(),
  });
}

/** The layout of the one widget that was asked for; null for the whole Overview. */
async function onlyLayout(
  deps: OverviewOperationDeps,
  projectId: string,
  params: WidgetParams,
  auth: McpAuthContext,
): Promise<OverviewLayout | null> {
  const id = widgetOf(params);
  if (id === undefined) return null;
  if (!isDashboardItem(id))
    return onlyWidget(requireWidget(id, await deps.offeredWidgets(projectId, auth)));
  const ref = parseDashboardItem(id);
  const source = ref && (await deps.dashboardWidget(projectId, ref));
  if (!source) throw refused({ ok: false, reason: "no_source" });
  const { title, h } = source;
  return [{ id, x: 0, y: 0, w: GRID_COLUMNS, h, removed: false, title }];
}

interface WidgetParams {
  widget?: string;
  dashboardId?: string;
  widgetId?: string;
}

/** One of the Overview's own by name, or a dashboard widget by its two IDs. */
function widgetOf({ widget, dashboardId, widgetId }: WidgetParams): string | undefined {
  if (dashboardId === undefined && widgetId === undefined) return widget;
  if (dashboardId === undefined || widgetId === undefined || widget !== undefined)
    throw invalidParams("A dashboard widget needs dashboardId and widgetId, and no widget.", [
      {
        path:
          dashboardId === undefined
            ? "dashboardId"
            : widgetId === undefined
              ? "widgetId"
              : "widget",
        message: "Give dashboardId and widgetId together, without widget.",
      },
    ]);
  return dashboardItemId(dashboardId, widgetId);
}

function refused({ reason }: LayoutRefused): McpOperationError {
  if (reason === "not_found") return notFound("project");
  if (reason === "invalid") return invalidParams(LAYOUT_REFUSALS.invalid);
  if (reason === "no_source")
    return invalidParams(
      `${LAYOUT_REFUSALS.no_source} list_dashboards and get_dashboard give the IDs.`,
      [{ path: "widgetId", message: "Not a widget of that dashboard." }],
    );
  if (reason === "not_kept")
    return invalidParams(LAYOUT_REFUSALS.not_kept, [
      { path: "changeId", message: "Not a change in the history." },
    ]);
  if (reason === "stale")
    return new McpOperationError(
      "conflict",
      `${LAYOUT_REFUSALS.stale} Call list_overview_changes to read the latest changes and the revision.`,
      { reason },
    );
  const code = reason === "nothing_to_undo" || reason === "too_many" ? "conflict" : "forbidden";
  return new McpOperationError(code, LAYOUT_REFUSALS[reason], { reason });
}

/** What a change, an undo and a restore answer. */
function changedResult(changed: LayoutChangeResult) {
  if (!changed.ok) throw refused(changed);
  return {
    data: { changed: changed.changed, layout: snapshotView(changed) },
    hint: changed.changed
      ? "The web page shows this layout when the person loads the Overview again."
      : "The layout was that one already. Nothing changed.",
  };
}

interface ChangeParams extends WidgetParams {
  change: (typeof CHANGES)[number];
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

const NEEDS: Record<ChangeParams["change"], readonly ("widget" | "x" | "y" | "w" | "h")[]> = {
  move: ["widget", "x", "y"],
  resize: ["widget", "w", "h"],
  add: ["widget"],
  remove: ["widget"],
  reset: [],
};

function layoutChange(params: ChangeParams): Record<string, unknown> {
  const needs = NEEDS[params.change];
  const given = { ...params, widget: widgetOf(params) };
  const missing = needs.filter((name) => given[name] === undefined);
  if (missing.length > 0)
    throw invalidParams(
      `The change "${params.change}" needs these parameters: ${missing.join(", ")}.`,
      missing.map((path) => ({ path, message: "Required for this change." })),
    );
  return {
    kind: params.change,
    ...Object.fromEntries(needs.map((name) => [name, given[name]])),
  };
}

function pageData(data: FocusedOverviewData, words: boolean) {
  return {
    project: { id: data.project.id, name: data.project.name },
    // The page has no window switch: it always shows the last 30 days.
    href: data.root,
    range: data.rangeParam,
    lastEventAt: data.lastEventAt?.toISOString() ?? null,
    hasTelemetry: data.hasTelemetry,
    traces: data.tracesSeen,
    // The agent's cards sit above the widgets, not in the layout (plan decision overview-agent-panel).
    ...(data.needs_you ? { needsYou: needsYouView(data.needs_you, words) } : {}),
  };
}

function snapshotView({ layout, revision, undo }: LayoutSnapshot) {
  return { ...layoutView(layout), revision, undoTakesBack: undo };
}

function changeView(entry: LayoutHistoryEntry) {
  const { id, kind, personId, source, at, summary, layout, current } = entry;
  return {
    id,
    kind,
    what: summary,
    at: at.toISOString(),
    author: { personId },
    source: source.kind,
    ...(source.kind === "mcp" ? { client: source.client } : {}),
    current,
    layout: layout && layoutView(layout),
  };
}

/** The visible widgets in reading order, then the removed ones. */
function layoutView(layout: OverviewLayout) {
  return {
    columns: 12,
    widgets: [
      ...visibleWidgets(layout).map(({ x, y, w, h, ...entry }) => ({
        id: entry.id,
        ...itemNames(entry),
        removed: false,
        x,
        y,
        w,
        h,
      })),
      ...layout.filter(({ removed }) => removed).map(({ id }) => ({ id, removed: true })),
    ],
  };
}

/** What names a dashboard widget in a call. */
function itemNames(entry: Pick<OverviewPlacement, "id" | "title">) {
  if (!isDashboardItem(entry.id)) return {};
  return { ...parseDashboardItem(entry.id), name: placementTitle(entry) };
}

const ITEM_ROWS = 20;

/** The numbers as query_monitoring gives them, or why there are none. */
function dashboardWidgetsView(data: FocusedOverviewData, tracker: TruncationTracker) {
  const { dashboards, layout } = data;
  return visibleWidgets(layout).flatMap((entry): object[] => {
    if (!isDashboardItem(entry.id)) return [];
    const names = { id: entry.id, ...itemNames(entry) };
    if (dashboards === "failed") return [{ ...names, failed: true }];
    const item = dashboards?.[entry.id];
    if (!item) return [];
    if (item.kind === "broken")
      return [{ ...names, ...(item.title ? { name: item.title } : {}), problem: item.problem }];
    const { title, dashboard, widget, result, filters } = item;
    return [
      {
        ...names,
        name: title,
        dashboard: dashboard.name,
        href: dashboard.href,
        chart: widget.chart,
        filters,
        summary: headline(widget.query, result),
        result:
          result && result.kind !== "refused"
            ? cappedResult(widget.query, result, ITEM_ROWS, tracker)
            : result,
      },
    ];
  });
}

/** Said only when the spend leaves calls out: spendUsd alone would read as the whole of it. */
function spendHint({ metrics }: FocusedOverviewData): string | null {
  const calls = metrics && metrics !== "failed" ? (metrics.traces.unpricedCalls ?? 0) : 0;
  if (calls === 0) return null;
  return `metrics.spendUsd leaves out ${calls} model calls with no price. An admin sets a model's price in Settings › Model pricing.`;
}

function metricsView(metrics: MetricsData | "failed", costSplit: CostSplit | "failed" | null) {
  if (metrics === "failed") return { failed: true };
  const numbers = ({
    count,
    errorCount,
    errorRate,
    p50DurationMs,
    costUsd,
    unpricedCalls = 0,
  }: typeof metrics.traces) => ({
    runs: count,
    failedRuns: errorCount,
    failedShare: round(errorRate),
    medianDurationMs: p50DurationMs === null ? null : round(p50DurationMs, 2),
    spendUsd: costUsd,
    // Above 0, spendUsd leaves these calls out: their model has no price.
    unpricedCalls,
  });
  return {
    ...numbers(metrics.traces),
    // Adds up to spendUsd; a null cache cost was not reported.
    costSplit: costSplit === "failed" ? { failed: true } : costSplit && roundCostSplit(costSplit),
    previous: metrics.previous ? numbers(metrics.previous) : null,
    sdk: metrics.sdk ? { current: metrics.sdk.current, previous: metrics.sdk.previous } : null,
    href: `${metrics.root}/traces?range=${metrics.rangeParam}`,
  };
}

function topologyView(topology: Topology | "failed") {
  if (topology === "failed") return { failed: true };
  return {
    nodes: topology.nodes.map((node) => ({
      id: node.id,
      kind: node.kind,
      name: node.name,
      count: node.count,
      errorRate: round(node.errorRate),
      failing: node.failing,
      unhealthy: node.unhealthy,
      repo: node.repo,
      costUsd: node.costUsd === null ? null : round(node.costUsd),
      p95Ms: node.p95Ms === null ? null : Math.round(node.p95Ms),
      evals: node.evals && { correct: round(node.evals.correct), cases: node.evals.cases },
    })),
    edges: topology.edges,
    leftOut: topology.omitted,
  };
}

function healthView({ windowDays, href, card }: FocusedHealth) {
  return {
    windowDays,
    href,
    ...(card.kind === "score"
      ? {
          score: card.score.value,
          stillCalculating: card.early,
          ...(card.lowConfidence ? { lowConfidence: card.lowConfidence } : {}),
          lostPoints: card.lost.map(({ level, label, lost }) => ({
            category: level,
            label,
            points: lost,
          })),
        }
      : {
          score: null,
          why: card.line,
          reason: card.reason,
          ...(card.progress ? { progress: card.progress } : {}),
          ...(card.reason === "failed" ? { failed: true } : {}),
        }),
  };
}

/** The caller's cards, as list_agent_cards gives them, without their evidence and visuals (a fix's face stays). */
function needsYouView(needsYou: NeedsYou | "failed", words: boolean) {
  if (needsYou === "failed") return { failed: true };
  return {
    count: countedCards(needsYou.cards).length,
    cards: needsYou.cards.map((card) => ({
      id: card.id,
      kind: card.kind,
      status: card.status,
      severity: card.severity,
      ...(words ? cardWords(card) : {}),
    })),
    limit: needsYou.limit,
    hint: needsYou.limit.allowed
      ? "Read one card with get_agent_card. Act on one with resolve_agent_card."
      : "The agent stopped at its limit: it makes no new card until the reset. The cards here stay actionable: read one with get_agent_card, act on one with resolve_agent_card.",
  };
}

/** What the agent wrote on a card, from the traces, and what a caller does with it. */
function cardWords(card: NeedsYou["cards"][number]) {
  return {
    title: card.title,
    summary: card.summary,
    ...(card.action ? { action: card.action } : {}),
    ...(card.resolution ? { resolution: card.resolution, outcome: card.outcome } : {}),
    // RTL-2306: a card about a fix shows its stage, live metric and eval results, as on Overview.
    ...(card.fix ? { fix: card.fix } : {}),
    actions: card.actions,
    ...(card.threadHref ? { threadHref: card.threadHref } : {}),
    // Ratel's own card: what it offers to set up, and where a person does it.
    ...(card.setup ? { setup: card.setup } : {}),
  };
}

function attentionView(attention: FocusedAttention, root: string, words: boolean) {
  return {
    rows: attention.items.map((item) => attentionRow(item, root, words)),
    moreIssues: attention.moreIssues,
    // Agent health still locked: its issues are not listed until it opens (`healthUnlock`).
    ...(attention.healthLock
      ? {
          healthLock: {
            turns: attention.healthLock.turns,
            floor: attention.healthLock.floor,
            line: healthUnlockLine(attention.healthLock),
          },
        }
      : {}),
    ...(attention.items.length === 0 && !attention.partial ? { state: attention.state } : {}),
    href: attention.healthHref,
    ...(attention.partial ? { partial: true } : {}),
  };
}

function tasksView(tasks: FocusedTasks | "failed") {
  if (tasks === "failed") return { failed: true };
  return {
    windowDays: tasks.windowDays,
    href: tasks.href,
    totals: { ...numbersView(tasks.totals), unknown: tasks.totals.unknown },
    change: tasks.change,
  };
}

function alertsView(alerts: FocusedAlerts | "failed") {
  if (alerts === "failed") return { failed: true };
  return {
    count: alerts.items.length,
    rows: alerts.items,
    ...(alerts.added ? { added: alerts.added } : {}),
    href: alerts.href,
    rules: alerts.rules,
  };
}

function attentionRow(item: AttentionItem, root: string, words: boolean) {
  const { subject } = item;
  return {
    key: item.key,
    urgency: item.tone,
    about: item.mark,
    title: item.title,
    subject:
      subject === null
        ? null
        : subject.kind === "tools"
          ? { tools: subject.tools.map(({ name }) => name), more: subject.more }
          : words
            ? { [subject.kind]: subject.name }
            : null,
    figure: `${item.figure.value} ${item.figure.caption}`,
    href: item.target.kind === "link" ? item.target.href : `${root}?peek=${item.target.peek}`,
  };
}

/** Successful tasks is offered while the project's organization has `sentimentAnalysis` on; a failed decision is off. */
async function tasksOfferedTo(projectId: string): Promise<boolean> {
  const organization = await getOrganizationByProjectId(projectId).catch(() => null);
  return organization !== null && (await sentimentAnalysisEnabled(organization).catch(() => false));
}

/** A person (not a project key) has the agent's block in their layout. */
async function setupForCaller(_projectId: string, auth: McpAuthContext): Promise<boolean> {
  return !isProjectBound(auth);
}
