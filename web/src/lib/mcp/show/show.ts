/**
 * PROTOTYPE (branch claude/mcp-show-prototype): the `show` tool, one MCP Apps card made of blocks.
 *
 * Each block names data that Ratel reads itself, through the operation that already reads it
 * (query_monitoring for a metric or RQL, get_run_summary, get_agent_health, get_dashboard,
 * list_agent_cards), called
 * through dispatch with the caller's own credential: the same scope, flag and access checks. No
 * block carries a value written by the agent.
 *
 * The result's text starts with what the card shows, one line per block; the view reads the
 * blocks, normalized to a few shapes, from `_meta["sh.ratel/view"]`.
 */
import { z } from "zod";
import { MAX_SQL_TEXT, QUERY_VERSION } from "@/lib/contracts/query";
import type { DispatchResult } from "@/lib/mcp/dispatch";
import { RQL_VERSION } from "@/lib/synthesis/rql/compile";
import { formatMetric } from "@/lib/views/dashboards/chart-model";
import { traceHref } from "@/lib/views/scorers/paths";

export const SHOW_TOOL = "show";
export const SHOW_TITLE = "Show a card";

export const SHOW_DESCRIPTION = `Shows the person a small Ratel card in the chat, made of 1 to 4 blocks. Call it once you have the answer, at the point of your reply where the person should see it; each call draws one card. Several small calls between your sentences are better than one big card, and most answers need no card. Never call it for a step of your own investigation.
Each block names data that Ratel reads itself: a query (the same object query_monitoring takes, or {"kind":"sql","text":RQL} as run_rql), a run, an agent's health, a saved dashboard, the agent's open cards. The card shows only figures Ratel computed; a figure you derived goes in your sentence. The result lists the figures the card shows: explain them, do not repeat them.
Blocks: number (one figure; compare:"previous" adds the change on the window before), chart (spark: a line and its last value; line or bar), table (5 rows at most), run (status, totals, its steps; Replay opens full screen), health (score and top issues), dashboard (alone in its card: its first figures; the grid opens full screen), cards (the open Needs you cards, 3 at most: the person accepts, dismisses or defers each one in the card, as on the Overview).`;

const timeParam = z.string().max(40).optional().describe("ISO 8601. Default: the query's window.");
const titleParam = z.string().max(60).optional();
const queryParam = z
  .record(z.string(), z.unknown())
  .describe(
    'A query object as query_monitoring takes it (describe_monitoring_schema), or {"kind":"sql","text":"select …"} (describe_rql_schema).',
  );

const numberBlock = z.strictObject({
  kind: z.literal("number"),
  title: titleParam,
  query: queryParam,
  compare: z.literal("previous").optional().describe("Also the change on the window before."),
  since: timeParam,
  until: timeParam,
});
const chartBlock = z.strictObject({
  kind: z.literal("chart"),
  title: titleParam,
  query: queryParam,
  chart: z.enum(["spark", "line", "bar"]).optional().describe("Default: line."),
  since: timeParam,
  until: timeParam,
});
const tableBlock = z.strictObject({
  kind: z.literal("table"),
  title: titleParam,
  query: queryParam,
  since: timeParam,
  until: timeParam,
});
const runBlock = z.strictObject({
  kind: z.literal("run"),
  traceId: z.string().min(1).max(64).describe("A run's trace id."),
});
const healthBlock = z.strictObject({
  kind: z.literal("health"),
  windowDays: z.union([z.literal(7), z.literal(30), z.literal(90)]).optional(),
});
const dashboardBlock = z.strictObject({
  kind: z.literal("dashboard"),
  dashboardId: z.string().min(1).max(64).describe("A saved dashboard, from list_dashboards."),
});
const cardsBlock = z.strictObject({
  kind: z.literal("cards"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(3)
    .optional()
    .describe("How many open cards to show, the most urgent first. Default 3."),
});

export const blockSchema = z.discriminatedUnion("kind", [
  numberBlock,
  chartBlock,
  tableBlock,
  runBlock,
  healthBlock,
  dashboardBlock,
  cardsBlock,
]);
export type Block = z.infer<typeof blockSchema>;

const TALL: ReadonlySet<Block["kind"]> = new Set([
  "chart",
  "table",
  "run",
  "health",
  "dashboard",
  "cards",
]);

export const showParams = z.object({
  projectId: z.string().optional().describe("Default: the project of the credential."),
  title: z.string().max(80).optional().describe("One line above the blocks."),
  blocks: z
    .array(blockSchema)
    .min(1)
    .max(4)
    .describe("1 to 4 blocks; at most 2 that are not number; a dashboard stays alone.")
    .superRefine((blocks, ctx) => {
      if (blocks.filter((block) => TALL.has(block.kind)).length > 2)
        ctx.addIssue({ code: "custom", message: "At most 2 blocks that are not number." });
      if (blocks.length > 1 && blocks.some((block) => block.kind === "dashboard"))
        ctx.addIssue({ code: "custom", message: "A dashboard block stays alone in its card." });
    }),
});
export type ShowParams = z.infer<typeof showParams>;

/** One operation call through dispatch, as the caller. */
export type CallOperation = (
  operationId: string,
  args: Record<string, unknown>,
) => Promise<DispatchResult>;

// ---------------------------------------------------------------- shapes the view draws

export type Unit = "count" | "ratio" | "ms" | "tokens" | "usd" | "score" | "number";

export interface NumberItem {
  label: string;
  value: number | null;
  unit: Unit;
  /** The same figure on the window before, with compare. */
  previous?: number | null;
  /** Its value per bucket over the window, drawn small under it. */
  trend?: (number | null)[];
}
export interface SeriesShape {
  name: string;
  values: (number | null)[];
}

/** The console's own widget for a query block: what WidgetBody draws on a dashboard. */
export interface ConsoleWidget {
  projectId: string;
  range: { preset: string; from: string; to: string };
  filters: Record<string, unknown>;
  widget: { title: string; query: Record<string, unknown>; chart: string };
  result: unknown;
}

export type ShownBlock =
  | {
      kind: "number";
      title: string;
      items: NumberItem[];
      href?: string;
      source: string;
      console?: ConsoleWidget;
    }
  | {
      kind: "chart";
      title: string;
      chart: "spark" | "line" | "bar";
      unit: Unit;
      buckets: string[];
      series: SeriesShape[];
      href?: string;
      source: string;
      console?: ConsoleWidget;
    }
  | {
      kind: "table";
      title: string;
      columns: { name: string; unit: Unit | "text" }[];
      rows: (string | number | null)[][];
      more: number;
      href?: string;
      source: string;
      console?: ConsoleWidget;
    }
  | {
      kind: "run";
      traceId: string;
      title: string;
      status: string;
      startedAt: string | null;
      error: string | null;
      totals: { durationMs: number | null; tokens: number | null; costUsd: number | null };
      steps: {
        kind: string;
        title: string;
        offsetMs: number;
        durationMs: number;
        failed: boolean;
      }[];
      hiddenSteps: number;
      href: string;
      source: string;
    }
  | {
      kind: "health";
      windowDays: number;
      score: { value: number; band: string; change: number | null } | null;
      line: string;
      issues: { title: string; about: string | null; points: number | null; tone: string }[];
      more: number;
      href: string;
      source: string;
    }
  | {
      kind: "dashboard";
      name: string;
      widgetCount: number;
      first: NumberItem[];
      widgets: {
        name: string;
        layout: { x: number; y: number; w: number; h: number };
        block: ShownBlock | { kind: "text"; title: string; text: string };
      }[];
      href: string;
      source: string;
      /** get_dashboard's own view model, which the side panel draws as the console does. */
      console?: Record<string, unknown>;
    }
  | ShownCards;

/**
 * The open Needs you cards, as list_agent_cards gives them (cardDto): the view draws each with the
 * console's AgentCard and acts on it through resolve_agent_card.
 */
export type ShownCards = {
  kind: "cards";
  cards: Record<string, unknown>[];
  more: number;
  href: string;
  source: string;
};

export interface ShowOutcome {
  /** The text the model reads first. */
  text: string;
  blocks: ShownBlock[];
  lines: string[];
}

export class ShowBlockError extends Error {
  constructor(
    readonly index: number,
    readonly body: { error: string; message: string; details?: unknown },
  ) {
    super(`blocks[${index}]: ${body.message}`);
  }
}

// ---------------------------------------------------------------- resolution

type Data = Record<string, unknown>;

function ok(index: number, result: DispatchResult): Data {
  if (!result.ok) {
    const body = result as unknown as { error: string; message: string; details?: unknown };
    throw new ShowBlockError(index, body);
  }
  return (result.data ?? {}) as Data;
}

/** A query as the agent may write it: kind sql without its version fields gets the current ones. */
function asQuery(raw: Record<string, unknown>): Record<string, unknown> {
  const query: Record<string, unknown> = { version: QUERY_VERSION, ...raw };
  if (query.kind === "sql" && query.rqlVersion === undefined) query.rqlVersion = RQL_VERSION;
  if (query.kind === "sql" && typeof query.text === "string" && query.text.length > MAX_SQL_TEXT)
    query.text = query.text.slice(0, MAX_SQL_TEXT);
  return query;
}

/** The window a block reads: its own, or the default of its query kind, made explicit for compare. */
function windowOf(block: { since?: string; until?: string }, sql: boolean, now: Date) {
  const until = block.until ? new Date(block.until) : now;
  const days = sql ? 1 : 7;
  const since = block.since ? new Date(block.since) : new Date(until.getTime() - days * 86_400_000);
  return { since, until };
}

const iso = (date: Date) => date.toISOString();

/** A unit for an RQL column, from its name: RQL columns carry a type, not a unit. */
function columnUnit(name: string, type: string): Unit | "text" {
  if (!/int|float|double|decimal|numeric|number/i.test(type)) return "text";
  if (/cost|usd|spend|price/i.test(name)) return "usd";
  if (/rate|ratio|share|pct/i.test(name)) return "ratio";
  if (/latency|duration|_ms$|ms$/i.test(name)) return "ms";
  if (/token/i.test(name)) return "tokens";
  return "count";
}

interface MetricShape {
  kind: "metric";
  unit: Unit | null;
  bucket: string;
  buckets: string[];
  series: {
    groups: ({ value: string; label?: string } | string)[];
    total: number | null;
    values: (number | null)[];
  }[];
}
interface SqlShape {
  kind: "sql";
  columns: { name: string; type: string }[];
  rows: unknown[][];
}

/** A query's capped result as one block of a kind: what query_monitoring answered, reshaped. */
export function shapeResult(
  want: "number" | "chart" | "table",
  title: string,
  result: unknown,
  extra: { chart?: "spark" | "line" | "bar"; href?: string; source: string; label?: string },
): ShownBlock | null {
  const r = result as MetricShape | SqlShape | { kind: string } | null;
  if (!r) return null;
  if (r.kind === "metric") {
    const metric = r as MetricShape;
    const unit = metric.unit ?? "number";
    const name = (series: MetricShape["series"][number]) =>
      series.groups.length
        ? series.groups
            .map((group) => (typeof group === "string" ? group : (group.label ?? group.value)))
            .join(" · ")
        : title;
    if (want === "number")
      return {
        kind: "number",
        title,
        items: [
          {
            label: extra.label ?? title,
            value: metric.series[0]?.total ?? null,
            unit,
            ...(metric.buckets.length > 2 && metric.series[0]
              ? { trend: metric.series[0].values }
              : {}),
          },
        ],
        href: extra.href,
        source: extra.source,
      };
    if (want === "chart")
      return {
        kind: "chart",
        title,
        chart: extra.chart ?? "line",
        unit,
        buckets: metric.buckets,
        series: metric.series
          .slice(0, extra.chart === "spark" ? 1 : 3)
          .map((series) => ({ name: name(series), values: series.values })),
        href: extra.href,
        source: extra.source,
      };
    return {
      kind: "table",
      title,
      columns: [
        { name: "Group", unit: "text" },
        { name: title, unit },
      ],
      rows: metric.series.slice(0, 5).map((series) => [name(series), series.total]),
      more: Math.max(0, metric.series.length - 5),
      href: extra.href,
      source: extra.source,
    };
  }
  if (r.kind === "sql") {
    const table = r as SqlShape;
    const units = table.columns.map(({ name, type }) => columnUnit(name, type));
    if (want === "number") {
      const at = units.findIndex((unit) => unit !== "text");
      const value = at >= 0 ? (table.rows[0]?.[at] as number | null) : null;
      return {
        kind: "number",
        title,
        items: [
          {
            label: extra.label ?? title,
            value: typeof value === "number" ? value : value === null ? null : Number(value),
            unit: at >= 0 ? (units[at] as Unit) : "number",
          },
        ],
        href: extra.href,
        source: extra.source,
      };
    }
    if (want === "chart") {
      // First column: the x (a time or a label); every number column after it a series.
      const numeric = units.map((unit, index) => (index > 0 && unit !== "text" ? index : -1));
      const at = numeric.filter((index) => index > 0).slice(0, extra.chart === "spark" ? 1 : 3);
      return {
        kind: "chart",
        title,
        chart: extra.chart ?? "line",
        unit: (units[at[0]] as Unit) ?? "number",
        buckets: table.rows.map((row) => String(row[0] ?? "")),
        series: at.map((index) => ({
          name: table.columns[index].name,
          values: table.rows.map((row) => (row[index] === null ? null : Number(row[index]))),
        })),
        href: extra.href,
        source: extra.source,
      };
    }
    return {
      kind: "table",
      title,
      columns: table.columns.slice(0, 4).map(({ name }, index) => ({ name, unit: units[index] })),
      rows: table.rows
        .slice(0, 5)
        .map((row) => row.slice(0, 4).map((cell) => cell as string | number | null)),
      more: Math.max(0, table.rows.length - 5),
      href: extra.href,
      source: extra.source,
    };
  }
  return null;
}

function queryTitle(given: string | undefined, data: Data): string {
  if (given) return given;
  const name = typeof data.name === "string" ? data.name : "Query";
  return name === "RQL query" ? "RQL" : name;
}

function sourceOf(query: Record<string, unknown>): string {
  if (query.kind === "sql") return "Ratel · RQL";
  const measures =
    (query.measures as { measure?: string; aggregation?: string }[] | undefined) ?? [];
  const first = measures[0];
  return first ? `Ratel · ${first.measure}, ${first.aggregation}` : `Ratel · ${String(query.kind)}`;
}

const fmt = (value: number | null, unit: Unit | "text") =>
  unit === "text" ? String(value ?? "–") : formatMetric(value, unit);

/** What a query block shows, in words: the figures of the card, formatted as the card formats them. */
function describe(block: ShownBlock): string | null {
  if (block.kind === "number")
    return `${block.items.map((item) => fmt(item.value, item.unit)).join(", ")}.`;
  if (block.kind === "chart") {
    return block.series
      .map((series) => {
        const values = series.values.filter((value): value is number => value !== null);
        if (values.length === 0) return `${series.name}: no data`;
        const peak = Math.max(...values);
        const name = block.series.length > 1 ? `${series.name}: ` : "";
        return `${name}${fmt(values[0], block.unit)} on ${block.buckets[0]?.slice(0, 10)}, ${fmt(values[values.length - 1], block.unit)} on ${block.buckets[block.buckets.length - 1]?.slice(0, 10)}, peak ${fmt(peak, block.unit)}`;
      })
      .join("; ")
      .concat(".");
  }
  if (block.kind === "table") {
    const rows = block.rows.map((row) =>
      row
        .map((cell, index) =>
          typeof cell === "number" ? fmt(cell, block.columns[index].unit) : String(cell ?? "–"),
        )
        .join(" | "),
    );
    return `${block.columns.map((column) => column.name).join(" | ")}; ${rows.join("; ")}${block.more ? `; ${block.more} more rows` : ""}.`;
  }
  return null;
}

async function resolveQueryBlock(
  index: number,
  block: z.infer<typeof numberBlock> | z.infer<typeof chartBlock> | z.infer<typeof tableBlock>,
  call: CallOperation,
  now: Date,
  projectId: string,
): Promise<{ block: ShownBlock; line: string }> {
  const query = asQuery(block.query);
  const sql = query.kind === "sql";
  const window = windowOf(block, sql, now);
  const chart =
    block.kind === "number"
      ? "number"
      : block.kind === "table"
        ? "table"
        : block.chart === "bar"
          ? "bar"
          : "line";
  const args = { query, chart, since: iso(window.since), until: iso(window.until) };
  const answer = await call("query_monitoring", args);
  const data = ok(index, answer);
  const title = queryTitle(block.title, data);
  const href = typeof data.href === "string" ? data.href : undefined;
  const shown = shapeResult(block.kind, title, data.result, {
    chart: block.kind === "chart" ? block.chart : undefined,
    href,
    source: sourceOf(query),
  });
  if (!shown)
    throw new ShowBlockError(index, {
      error: "invalid_params",
      message: `A ${block.kind} block draws a metric or an RQL query; this query is of kind ${String(query.kind)}. Use query_monitoring for it.`,
    });
  const widget = consoleWidget(answer, query, chart, title, data.result, window, projectId);
  if (widget) (shown as { console?: ConsoleWidget }).console = widget;
  let line = `${title}: ${describe(shown) ?? String(data.summary ?? "").trim()}`;
  if (block.kind === "number" && block.compare === "previous" && shown.kind === "number") {
    const span = window.until.getTime() - window.since.getTime();
    const before = await call("query_monitoring", {
      query,
      since: iso(new Date(window.since.getTime() - span)),
      until: iso(window.since),
    });
    const previous = shapeResult("number", title, ok(index, before).result, { source: "" });
    const value = previous?.kind === "number" ? (previous.items[0].value ?? null) : null;
    shown.items[0].previous = value;
    const current = shown.items[0].value;
    if (current !== null && value) {
      const change = (current - value) / value;
      line += ` ${change >= 0 ? "+" : ""}${Math.round(change * 100)}% on the window before (${fmt(value, shown.items[0].unit)}).`;
    }
  }
  if (href) line += ` Open in Ratel: ${href}`;
  return { block: shown, line };
}

/**
 * The widget the console would draw for this query: query_monitoring's own view when it gives one
 * (a metric query), else the RQL query and its table, as a dashboard keeps an RQL widget.
 */
function consoleWidget(
  answer: unknown,
  query: Record<string, unknown>,
  chart: string,
  title: string,
  result: unknown,
  window: { since: Date; until: Date },
  projectId: string,
): ConsoleWidget | undefined {
  const view = (answer as { view?: Data }).view as
    | {
        projectId: string;
        range: ConsoleWidget["range"];
        filters?: Record<string, unknown>;
        widgets?: { widget?: ConsoleWidget["widget"]; result?: unknown }[];
      }
    | undefined;
  const first = view?.widgets?.[0];
  if (view && first?.widget)
    return {
      projectId: view.projectId,
      range: view.range,
      filters: view.filters ?? {},
      widget: first.widget,
      result: first.result ?? null,
    };
  if (query.kind !== "sql") return undefined;
  return {
    projectId,
    range: { preset: "exact", from: window.since.toISOString(), to: window.until.toISOString() },
    filters: {},
    widget: { title, query, chart },
    result,
  };
}

async function resolveRun(
  index: number,
  block: z.infer<typeof runBlock>,
  call: CallOperation,
  projectId: string,
): Promise<{ block: ShownBlock; line: string }> {
  const data = ok(index, await call("get_run_summary", { traceId: block.traceId, maxSteps: 60 }));
  const totals = (data.totals ?? {}) as Record<string, number | null>;
  const steps = ((data.steps as Data[] | undefined) ?? []).map((step) => ({
    kind: String(step.kind ?? ""),
    title: String(step.title ?? ""),
    offsetMs: Number(step.offsetMs ?? 0),
    durationMs: Number(step.durationMs ?? 0),
    failed: step.failed === true,
  }));
  const runError = data.runError as { message?: string; type?: string } | string | null;
  const error =
    typeof runError === "string" ? runError : (runError?.message ?? runError?.type ?? null);
  const tokens =
    totals.tokens ??
    (totals.inputTokens ?? 0) + (totals.outputTokens ?? 0) + (totals.cacheReadTokens ?? 0);
  const href = traceHref(projectId, String(data.traceId));
  const shown: ShownBlock = {
    kind: "run",
    traceId: String(data.traceId),
    title: String(data.title ?? "Run"),
    status: String(data.status ?? "unknown"),
    startedAt: (data.startedAt as string | null) ?? null,
    error,
    totals: {
      durationMs: totals.durationMs ?? null,
      tokens: tokens || null,
      costUsd: totals.costUsd ?? null,
    },
    steps,
    hiddenSteps: Number(data.hiddenStepCount ?? 0),
    href,
    source: `Ratel · run ${String(data.traceId).slice(0, 8)}…`,
  };
  const failed = steps.filter((step) => step.failed).length;
  return {
    block: shown,
    line: `Run ${shown.title} (${shown.traceId}): ${shown.status}, ${steps.length} steps${failed ? `, ${failed} failed` : ""}${error ? `, error: ${error}` : ""}.`,
  };
}

async function resolveHealth(
  index: number,
  block: z.infer<typeof healthBlock>,
  call: CallOperation,
  projectId: string,
): Promise<{ block: ShownBlock; line: string }> {
  const result = await call("get_agent_health", { windowDays: block.windowDays ?? 30, limit: 5 });
  const data = ok(index, result);
  const view = (result as { view?: Data }).view as
    | {
        score: { value: number; band: string; change: number | null } | null;
        line: string;
        rows: { title: string; about: string | null; points: number | null; tone: string }[];
      }
    | undefined;
  const rows = view?.rows ?? [];
  const shown: ShownBlock = {
    kind: "health",
    windowDays: Number(data.windowDays ?? block.windowDays ?? 30),
    score: view?.score
      ? { value: view.score.value, band: view.score.band, change: view.score.change ?? null }
      : null,
    line: view?.line ?? "",
    issues: rows
      .slice(0, 3)
      .map(({ title, about, points, tone }) => ({ title, about, points, tone })),
    more: Math.max(0, rows.length - 3),
    href: `/project/${encodeURIComponent(projectId)}/health?days=${String(data.windowDays ?? 30)}`,
    source: `Ratel · agent health, ${String(data.windowDays ?? 30)} days`,
  };
  const score = shown.score ? `score ${shown.score.value} (${shown.score.band})` : "no score yet";
  return {
    block: shown,
    line: `Agent health, ${shown.windowDays} days: ${score}. ${shown.line} Top issues: ${shown.issues.map((issue) => issue.title).join("; ") || "none"}.`,
  };
}

async function resolveDashboard(
  index: number,
  block: z.infer<typeof dashboardBlock>,
  call: CallOperation,
): Promise<{ block: ShownBlock; line: string }> {
  const result = await call("get_dashboard", { dashboardId: block.dashboardId });
  const data = ok(index, result);
  const view = (result as { view?: Data }).view as
    | {
        name: string;
        href: string;
        widgets: {
          title?: string;
          name?: string;
          layout: { x: number; y: number; w: number; h: number };
          widget?: { title: string; chart: string; query: Record<string, unknown> };
          result: unknown;
          summary?: string;
        }[];
      }
    | undefined;
  const summaries = ((data.widgets as Data[] | undefined) ?? []).map((widget) =>
    String(widget.summary ?? ""),
  );
  const widgets = (view?.widgets ?? []).map((entry, at) => {
    const title = entry.widget?.title || entry.title || entry.name || `Widget ${at + 1}`;
    const chart = entry.widget?.chart ?? "";
    const want = chart === "number" ? "number" : chart === "table" ? "table" : "chart";
    const shaped = entry.widget
      ? shapeResult(want, title, entry.result, {
          chart: chart === "bar" ? "bar" : "line",
          source: "",
        })
      : null;
    return {
      name: title,
      layout: entry.layout,
      block: shaped ?? { kind: "text" as const, title, text: summaries[at] ?? "" },
    };
  });
  const reading = [...widgets].sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x);
  const first = reading
    .flatMap(({ block }) => (block.kind === "number" ? block.items : []))
    .slice(0, 4);
  const shown: ShownBlock = {
    kind: "dashboard",
    name: view?.name ?? "Dashboard",
    widgetCount: widgets.length,
    first,
    widgets: reading,
    href: view?.href ?? "",
    source: `Ratel · dashboard ${block.dashboardId.slice(0, 8)}…`,
    ...(view ? { console: view as unknown as Record<string, unknown> } : {}),
  };
  return {
    block: shown,
    line: `Dashboard ${shown.name}, ${widgets.length} widgets. ${String(data.summary ?? "")
      .split("\n")
      .slice(1, 5)
      .join(" ")} Open in Ratel: ${shown.href}`,
  };
}

/** The cards that ask for the person: open, with an action left (list_agent_cards orders them). */
async function resolveCards(
  index: number,
  block: z.infer<typeof cardsBlock>,
  call: CallOperation,
  projectId: string,
): Promise<{ block: ShownBlock; line: string }> {
  const data = ok(index, await call("list_agent_cards", {}));
  const open = ((data.cards as Data[] | undefined) ?? []).filter(
    (card) => card.status === "open" && Array.isArray(card.actions) && card.actions.length > 0,
  );
  const limit = block.limit ?? 3;
  const shown: ShownCards = {
    kind: "cards",
    cards: open.slice(0, limit),
    more: Math.max(0, open.length - limit),
    href: `/project/${encodeURIComponent(projectId)}`,
    source: "Ratel · Needs you",
  };
  const titles = shown.cards.map((card) => String(card.title ?? ""));
  const line =
    open.length === 0
      ? "No card needs the person now."
      : `${open.length} ${open.length === 1 ? "card needs" : "cards need"} the person: ${titles.join("; ")}${shown.more ? `; and ${shown.more} more` : ""}. They can accept, dismiss or defer each one in the card.`;
  return { block: shown, line };
}

/** Resolve every block, in order; the first one that fails fails the whole call. */
export async function resolveShow(
  params: ShowParams,
  call: CallOperation,
  projectId: string,
  now: Date = new Date(),
): Promise<ShowOutcome> {
  const resolved = await Promise.all(
    params.blocks.map((block, index) => {
      switch (block.kind) {
        case "number":
        case "chart":
        case "table":
          return resolveQueryBlock(index, block, call, now, projectId);
        case "run":
          return resolveRun(index, block, call, projectId);
        case "health":
          return resolveHealth(index, block, call, projectId);
        case "dashboard":
          return resolveDashboard(index, block, call);
        case "cards":
          return resolveCards(index, block, call, projectId);
      }
    }),
  );
  const lines = resolved.map(({ line }) => line);
  const count = resolved.length;
  const text = [
    `The person now sees a Ratel card${params.title ? ` "${params.title}"` : ""} with ${count} ${count === 1 ? "block" : "blocks"}, right above your next sentence. It shows these figures; explain what they mean, do not repeat them:`,
    ...lines.map((line) => `- ${line}`),
  ].join("\n");
  return { text, blocks: resolved.map(({ block }) => block), lines };
}
