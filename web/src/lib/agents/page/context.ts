import { z } from "zod";

/**
 * What the member sees, as the agent reads it. Each
 * interactive message carries the page context of the moment it was sent: which page of the
 * project it is, and what is in view (the time range, the filters, the dashboard, its widgets or
 * Explore's panels, the selected one), plus the actions that the page declares. It is small and
 * structured: ids, names, filters and counts, never page HTML. The browser builds it
 * (`components/console/agent/PageContext.tsx`); the server keeps it only through
 * `parsePageContext`, which caps every field and refuses a page outside the member's project.
 * Safe for the browser.
 */

export type PageFilter = { field: string; values: string[] };

/** One thing in view: an Explore panel, a dashboard widget. */
export type PageItem = {
  kind: string;
  id: string;
  title: string;
  /** What it reads: RQL text, or the kind of query. */
  query?: string;
  /** Why its last run failed, as the member sees it: a refusal's message, a read failure. */
  error?: string;
};

/** An action the page declares, which the agent may ask the page to run. */
export type PageActionDeclaration = {
  id: string;
  title: string;
  description: string;
  /** Its params, by name, with a short description each. */
  params?: Record<string, string>;
  /**
   * The MCP operation that the action saves data through. Such an action never runs in the
   * browser: the agent's call goes to this operation, behind the member's inline approval.
   */
  operationId?: string;
};

/**
 * The page actions that save data, each with the MCP operation it saves through. This list is the
 * server's: the operation of a saving action comes from here, never from the context that the
 * browser sends, so a page cannot send the agent's call to another operation.
 */
export const SAVING_PAGE_ACTIONS = {
  change_widgets: "change_dashboard",
} as const;

/** The operation a page action saves through, or undefined for an action that runs on the page. */
export function savingOperationOf(actionId: string | null): string | undefined {
  return actionId !== null && Object.hasOwn(SAVING_PAGE_ACTIONS, actionId)
    ? (SAVING_PAGE_ACTIONS as Readonly<Record<string, string>>)[actionId]
    : undefined;
}

export type PageContext = {
  projectId: string;
  page: { id: string; title: string; path: string };
  timeRange?: { preset: string; from?: string; to?: string };
  filters?: PageFilter[];
  /** The one thing the page is about: the open dashboard. */
  subject?: { kind: string; id: string; name: string };
  items?: PageItem[];
  selection?: { kind: string; id: string; title?: string };
  /** The elements the agent may focus or pin a comment on (`data-agent-anchor`). */
  anchors?: string[];
  actions?: PageActionDeclaration[];
};

/** What a page adds to its identity: everything but the project and the page. */
export type PageView = Omit<PageContext, "projectId" | "page">;

const MAX_TEXT = 200;
const MAX_QUERY = 1_000;
const MAX_LIST = 20;
const MAX_ERROR = 300;

/** The time range as the pages hold it (`DashboardRange`, `TimeWindow`). */
export type RangeInput = { preset: string; from?: string | null; to?: string | null };

/** The filters as the pages hold them (`DashboardFilters`). */
export type FiltersInput = {
  environments?: readonly string[];
  services?: readonly string[];
  models?: readonly string[];
  agents?: readonly string[];
  properties?: Readonly<Record<string, readonly string[]>>;
};

/** A widget or a panel as the pages hold it (`WidgetInput`). */
export type WidgetLike = {
  id?: string;
  title: string;
  query: { kind: string; text?: string; name?: string };
  /** Why its last run failed, as the member sees it. */
  error?: string | null;
};

/** Explore: its panels over the filters and the time range of the address. */
export function explorePageView(input: {
  range: RangeInput;
  filters: FiltersInput;
  panels: readonly WidgetLike[];
  selectedPanel?: number | null;
}): PageView {
  const items = input.panels.map((panel, index) => widgetItem("panel", `${index + 1}`, panel));
  const selected = input.selectedPanel == null ? undefined : items[input.selectedPanel];
  return {
    timeRange: timeRange(input.range),
    filters: pageFilters(input.filters),
    items,
    ...(selected ? { selection: { kind: "panel", id: selected.id, title: selected.title } } : {}),
  };
}

/** A dashboard: its name, its widgets, the filters and the time range in view. */
export function dashboardPageView(input: {
  dashboard: { id: string; name: string };
  range: RangeInput;
  filters: FiltersInput;
  widgets: readonly (WidgetLike & { id: string })[];
  selectedWidgetId?: string | null;
}): PageView {
  const items = input.widgets.map((widget) => widgetItem("widget", widget.id, widget));
  const selected = items.find((item) => item.id === input.selectedWidgetId);
  return {
    subject: { kind: "dashboard", id: input.dashboard.id, name: clip(input.dashboard.name) },
    timeRange: timeRange(input.range),
    filters: pageFilters(input.filters),
    items,
    ...(selected ? { selection: { kind: "widget", id: selected.id, title: selected.title } } : {}),
  };
}

/** The filters in view, one entry per field with values; trace properties as `prop.<name>`. */
export function pageFilters(filters: FiltersInput): PageFilter[] {
  const fields: Array<[string, readonly string[] | undefined]> = [
    ["environment", filters.environments],
    ["service", filters.services],
    ["model", filters.models],
    ["agent", filters.agents],
    ...Object.entries(filters.properties ?? {}).map(
      ([name, values]): [string, readonly string[]] => [`prop.${name}`, values],
    ),
  ];
  return fields.flatMap(([field, values]) =>
    values && values.length > 0 ? [{ field, values: [...values] }] : [],
  );
}

/**
 * The page a path of the project shows: its id (the route under `/project/<id>/`, with ids as
 * `:id`) and a title. Null for a path outside the project.
 */
export function pageIdentity(
  pathname: string,
  projectId: string,
): { id: string; title: string; path: string } | null {
  const root = `/project/${projectId}`;
  if (pathname !== root && !pathname.startsWith(`${root}/`)) return null;
  const segments = pathname.slice(root.length).split("/").filter(Boolean);
  if (segments.length === 0) return { id: "overview", title: "Overview", path: pathname };
  const id = segments.map((segment) => (looksLikeId(segment) ? ":id" : segment)).join("/");
  const base = PAGE_TITLES[segments[0] ?? ""] ?? titleCase(segments[0] ?? "");
  const title = segments.length > 1 && looksLikeId(segments[1] ?? "") ? `${base}: one item` : base;
  return { id, title, path: pathname };
}

/**
 * The path that `go_to_page` may open, or null: a path of this project's console, with its query
 * and fragment. The server checks it before it writes the command and the browser checks it again
 * before it navigates; both navigate to the returned, normalized path.
 *
 * The check is on the path as the URL parser resolves it, not on the raw text: a dot segment in
 * any form (`..`, `%2e%2e`, `.%2E`), an encoded slash or backslash, a double encoding (`%25`), a
 * backslash and a control character are refused, so no path resolves outside `/project/<id>/`.
 */
export function projectPagePath(raw: string, projectId: string): string | null {
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  // The URL parser drops tabs and line breaks and reads a backslash as a slash.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point.
  if (/[\\\s\u0000-\u001f\u007f]/.test(raw)) return null;
  const rawPathname = raw.split(/[?#]/)[0] ?? "";
  if (/%(2e|2f|5c|25)/i.test(rawPathname)) return null;
  let url: URL;
  try {
    url = new URL(raw, PARSE_ORIGIN);
  } catch {
    return null;
  }
  // A dot segment or anything else the parser rewrote: the path is not what the text says.
  if (url.origin !== PARSE_ORIGIN || url.pathname !== rawPathname) return null;
  if (!pageIdentity(url.pathname, projectId)) return null;
  // The Overview's page id is "overview", and an agent may write it as a path: its route is the root.
  const root = `/project/${projectId}`;
  const pathname = url.pathname.replace(/\/+$/, "") === `${root}/overview` ? root : url.pathname;
  return `${pathname}${url.search}${url.hash}`;
}

const PARSE_ORIGIN = "https://console.invalid";

const pageFilterSchema = z.object({
  field: z.string().max(MAX_TEXT),
  values: z.array(z.string().max(MAX_TEXT)).max(MAX_LIST),
});

const pageContextSchema = z.object({
  projectId: z.string().uuid(),
  page: z.object({
    id: z.string().max(MAX_TEXT),
    title: z.string().max(MAX_TEXT),
    path: z.string().max(MAX_TEXT * 2),
  }),
  timeRange: z
    .object({
      preset: z.string().max(40),
      from: z.string().max(40).optional(),
      to: z.string().max(40).optional(),
    })
    .optional(),
  filters: z.array(pageFilterSchema).max(MAX_LIST).optional(),
  subject: z
    .object({
      kind: z.string().max(40),
      id: z.string().max(MAX_TEXT),
      name: z.string().max(MAX_TEXT),
    })
    .optional(),
  items: z
    .array(
      z.object({
        kind: z.string().max(40),
        id: z.string().max(MAX_TEXT),
        title: z.string().max(MAX_TEXT),
        query: z.string().max(MAX_QUERY).optional(),
        error: z.string().max(MAX_ERROR).optional(),
      }),
    )
    .max(MAX_LIST)
    .optional(),
  selection: z
    .object({
      kind: z.string().max(40),
      id: z.string().max(MAX_TEXT),
      title: z.string().max(MAX_TEXT).optional(),
    })
    .optional(),
  anchors: z
    .array(z.string().max(120))
    .max(MAX_LIST * 3)
    .optional(),
  actions: z
    .array(
      z.object({
        id: z.string().max(80),
        title: z.string().max(MAX_TEXT),
        description: z.string().max(MAX_TEXT * 2),
        params: z.record(z.string().max(80), z.string().max(MAX_TEXT)).optional(),
        operationId: z.string().max(80).optional(),
      }),
    )
    .max(MAX_LIST)
    .optional(),
});

/**
 * The page context a message may carry, or null. It must be of the member's project, on one of
 * its pages; every field is capped, and anything else is dropped (zod strips unknown keys). An
 * action's saving operation is set from the server's list.
 */
export function parsePageContext(raw: unknown, projectId: string): PageContext | null {
  const parsed = pageContextSchema.safeParse(raw);
  if (!parsed.success || parsed.data.projectId !== projectId) return null;
  if (!pageIdentity(parsed.data.page.path, projectId)) return null;
  const { actions, ...context } = parsed.data;
  if (!actions) return context;
  return {
    ...context,
    // The saving operation is the server's (`SAVING_PAGE_ACTIONS`), whatever the browser named.
    actions: actions.map(({ operationId: _fromBrowser, ...action }) => {
      const operationId = savingOperationOf(action.id);
      return operationId ? { ...action, operationId } : action;
    }),
  };
}

/** The page context as the model reads it: one short line per fact. */
export function pageContextText(context: PageContext): string {
  const lines = [`Page: ${context.page.title} (${context.page.id}, ${context.page.path})`];
  if (context.subject) {
    lines.push(`Open ${context.subject.kind}: ${context.subject.name} (id ${context.subject.id})`);
  }
  if (context.timeRange) {
    const { preset, from, to } = context.timeRange;
    lines.push(`Time range: ${preset}${from || to ? ` (${from ?? "…"} to ${to ?? "…"})` : ""}`);
  }
  if (context.filters) {
    lines.push(
      context.filters.length > 0
        ? `Filters: ${context.filters.map((f) => `${f.field} = ${f.values.join(" or ")}`).join("; ")}`
        : "Filters: none",
    );
  }
  for (const item of context.items ?? []) {
    lines.push(
      `In view, ${item.kind} ${item.id}: ${item.title}${item.query ? ` [${item.query}]` : ""}${item.error ? `; its last run failed: ${item.error}` : ""}`,
    );
  }
  if (context.selection) {
    lines.push(
      `Selected ${context.selection.kind}: ${context.selection.title ?? context.selection.id}`,
    );
  }
  if (context.anchors?.length) {
    lines.push(`Elements you can focus or pin a comment on: ${context.anchors.join(", ")}`);
  }
  for (const action of context.actions ?? []) {
    const params = Object.entries(action.params ?? {})
      .map(([name, about]) => `${name}: ${about}`)
      .join("; ");
    lines.push(
      `Page action ${action.id}: ${action.description}${params ? ` Params: ${params}.` : ""}${action.operationId ? ` Saves through ${action.operationId}, after the member's approval.` : ""}`,
    );
  }
  return lines.join("\n");
}

const PAGE_TITLES: Record<string, string> = {
  explore: "Explore",
  dashboards: "Dashboards",
  traces: "Traces",
  alerts: "Alerts",
  scorers: "Scorers",
  agent: "Agent",
  agents: "Agents",
  health: "Health",
  quality: "Quality",
  insights: "Insights",
  intents: "Intents",
  catalogs: "Catalogs",
  settings: "Settings",
  improvement: "Improvement",
  calibration: "Calibration",
  models: "Models",
  mcp: "MCP",
  playground: "Playground",
};

function widgetItem(kind: string, id: string, widget: WidgetLike): PageItem {
  const query =
    widget.query.kind === "sql" && widget.query.text
      ? clip(widget.query.text, MAX_QUERY)
      : widget.query.kind;
  return {
    kind,
    id,
    title: clip(widget.title || widget.query.name || widget.query.kind),
    query,
    ...(widget.error ? { error: clip(widget.error, MAX_ERROR) } : {}),
  };
}

function timeRange(range: RangeInput): NonNullable<PageContext["timeRange"]> {
  return {
    preset: range.preset,
    ...(range.from ? { from: range.from } : {}),
    ...(range.to ? { to: range.to } : {}),
  };
}

function looksLikeId(segment: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(segment) || /^\d+$/.test(segment);
}

function titleCase(segment: string): string {
  const words = segment.replace(/[-_]+/g, " ").trim();
  return words ? `${words[0]?.toUpperCase()}${words.slice(1)}` : "Page";
}

function clip(text: string, max = MAX_TEXT): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
