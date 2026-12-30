/**
 * The blocks of the `show` card (operations/show.ts): what each block may ask, how its data is read
 * and the shapes the view (mcp-apps/views/show) draws.
 *
 * Each block names data that Ratel reads itself, through the operation that already reads it
 * (query_monitoring for a metric or RQL, get_run_summary, get_agent_health, get_dashboard,
 * list_agent_cards, get_overview), called
 * as the same caller: the same scope, flag and access checks. No block carries a value written by
 * the agent.
 */
import { z } from "zod";
import { projectRoot } from "@/lib/console/navigation";
import { MEASURES, QUERY_VERSION, type Query } from "@/lib/contracts/query";
import type { CostSplit } from "@/lib/ingest/cost-split";
import { McpOperationError } from "@/lib/mcp/errors";
import type { OperationCall } from "@/lib/mcp/registry";
import { formatSharePercent } from "@/lib/readings/trace-signals/claims";
import type { ReadingCoverage } from "@/lib/readings/trace-signals/coverage";
import type { HealthScoreView } from "@/lib/readings/trace-signals/health-score";
import type { EarlyProgress } from "@/lib/readings/trace-signals/signals/early-reading";
import {
  agentHealthHref,
  type SignalKind,
  type WindowDays,
} from "@/lib/readings/trace-signals/view";
import { getMetric, type MetricUnit } from "@/lib/synthesis/metrics/catalog";
import type { QueryResult } from "@/lib/synthesis/metrics/query";
import { RQL_VERSION } from "@/lib/synthesis/rql/compile";
import { costLabel } from "@/lib/synthesis/traces/v2/cost-label";
import { formatMoney } from "@/lib/synthesis/traces/v2/format";
import type { RunSummary } from "@/lib/synthesis/traces/v2/run-summary";
import { formatMetric } from "@/lib/views/dashboards/chart-model";
import { rangeWindow } from "@/lib/views/dashboards/links";
import { formAsMetric } from "@/lib/views/dashboards/sql-chart";
import { metricOfForm } from "@/lib/views/dashboards/widget";
import { mcpServerHref } from "@/lib/views/evals/paths";
import { CONTEXT_PEEK } from "@/lib/views/home/context-peek";
import { percentChange, pointChange } from "@/lib/views/home/overview-model";
import { spendParts, spendTotal } from "@/lib/views/home/spend-parts";
import { stopsRun } from "@/lib/views/mcp-evals/domain/hosts";
import type { ServerEvalView } from "@/lib/views/mcp-evals/service";
import { traceHref } from "@/lib/views/scorers/paths";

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
  compare: z.literal("previous").optional().describe("Also the change against the window before."),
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
  limit: z.number().int().min(1).max(3).optional().describe("Default 3, the most urgent first."),
});
const spendBlock = z.strictObject({
  kind: z.literal("spend"),
  range: z.enum(["7d", "30d"]).optional().describe("Default 30d, as the Overview."),
});

const serverBlock = z.strictObject({
  kind: z.literal("server"),
  serverId: z
    .string()
    .min(1)
    .max(64)
    .describe("An MCP server of the code, from evals_server_list."),
});

export const blockSchema = z.discriminatedUnion("kind", [
  numberBlock,
  chartBlock,
  tableBlock,
  runBlock,
  healthBlock,
  dashboardBlock,
  cardsBlock,
  serverBlock,
  spendBlock,
]);
export type Block = z.infer<typeof blockSchema>;

const TALL: ReadonlySet<Block["kind"]> = new Set([
  "chart",
  "table",
  "run",
  "health",
  "dashboard",
  "cards",
  "server",
  "spend",
]);

/** The card's own rules: at most two blocks that are not number, and a dashboard alone. */
export const blocksParam = z
  .array(blockSchema)
  .min(1)
  .max(4)
  .describe(
    'number: one figure (compare "previous" adds the change on the window before). chart: spark (a line and its last value), line or bar. table: 5 rows at most. run: status, totals and steps. health: score and top issues. dashboard: its first figures, the grid on a click; alone in its card. cards: the open Needs you cards, which the person accepts, dismisses or defers in the card. server: the evals of an MCP server, its image, tools and refused hosts. spend: the Overview spend, split into cache writes, cache reads, uncached input and output, with the calls that have no price. At most 2 blocks that are not number.',
  )
  .superRefine((blocks, ctx) => {
    if (blocks.filter((block) => TALL.has(block.kind)).length > 2)
      ctx.addIssue({ code: "custom", message: "At most 2 blocks that are not number." });
    if (blocks.length > 1 && blocks.some((block) => block.kind === "dashboard"))
      ctx.addIssue({ code: "custom", message: "A dashboard block stays alone in its card." });
  });

export interface ShowParams {
  title?: string;
  blocks: Block[];
}

// ---------------------------------------------------------------- shapes the view draws

export type Unit = MetricUnit;

export interface NumberItem {
  label: string;
  value: number | null;
  unit: Unit;
  /** The same figure on the window before, with compare. */
  previous?: number | null;
  /** Its value per bucket over the window, drawn small under it. */
  trend?: (number | null)[];
  /** Which way of its change is good, as the Overview colours a change; null for neither. */
  goodWhen?: "up" | "down" | null;
  /** What the change compares with: "vs the 7 days before". */
  versus?: string;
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
      /** The console's widget for it, which the card draws. */
      console: ConsoleWidget;
    }
  | {
      kind: "table";
      title: string;
      columns: { name: string; unit: Unit | "text" }[];
      rows: (string | number | null)[][];
      more: number;
      href?: string;
      source: string;
      console: ConsoleWidget;
    }
  | {
      kind: "run";
      traceId: string;
      /** get_run_summary's run, as the console's run panel draws it (RunSummaryBody). */
      summary: RunSummary;
      /** The run is longer than the spans read. */
      truncated: boolean;
      href: string;
      source: string;
    }
  | {
      kind: "health";
      windowDays: number;
      score: { value: number; band: string; change: number | null } | null;
      /** The reading as the console's Health score card draws it; null without a score. */
      reading: Omit<HealthScoreView, "parts"> | null;
      /** The reading is early: the score is provisional (ScoreLead's `early`). */
      early: boolean;
      progress: EarlyProgress | null;
      /** How many of the window's runs the reading read. */
      coverage: ReadingCoverage | null;
      line: string;
      issues: {
        title: string;
        about: string | null;
        points: number | null;
        tone: string;
        kind: SignalKind | null;
        /** The row's worst issue, which the console opens for it. */
        issueId: string | null;
      }[];
      more: number;
      href: string;
      source: string;
    }
  | {
      kind: "dashboard";
      name: string;
      widgetCount: number;
      /** Its first number widgets, in reading order. */
      first: NumberItem[];
      href: string;
      source: string;
      /** get_dashboard's own view model, which the full screen draws as the console does. */
      console: Record<string, unknown>;
    }
  | ShownCards
  | {
      kind: "server";
      title: string;
      /** Whether evals can run now, or what stops them. */
      ready: boolean;
      line: string;
      evals: { name: string; kind: string }[];
      moreEvals: number;
      facts: { label: string; value: string; bad: boolean }[];
      href: string;
      source: string;
    }
  | {
      kind: "spend";
      days: number;
      /** What the spend paid for; its parts add up to it. */
      split: CostSplit;
      /** The model calls with no price, which the spend leaves out. */
      unpricedCalls: number;
      href: string;
      source: string;
    };

/**
 * The open Needs you cards, as list_agent_cards gives them (cardDto): the view draws each with the
 * console's AgentCard and acts on it through resolve_agent_card.
 */
export interface ShownCards {
  kind: "cards";
  cards: Record<string, unknown>[];
  more: number;
  href: string;
  source: string;
}

export interface ShowOutcome {
  /** What the card shows, in words: the text the model reads first. */
  summary: string;
  /** The same, one line per block. */
  lines: string[];
  blocks: ShownBlock[];
}

// ---------------------------------------------------------------- resolution

type Data = Record<string, unknown>;
type CallResult = Awaited<ReturnType<OperationCall>>;

/** A block's read, or its refusal as the card's, naming the block. */
function ok(index: number, result: CallResult): Data {
  if (!result.ok) {
    const { ok: _, error, message, ...detail } = result;
    throw new McpOperationError(error, `blocks[${index}]: ${message}`, detail);
  }
  return (result.data ?? {}) as Data;
}

/** A block that cannot be drawn from what its operation answered. */
function undrawable(index: number, message: string): McpOperationError {
  return new McpOperationError("invalid_params", `blocks[${index}]: ${message}`);
}

/** A query as the agent may write it: kind sql without its version fields gets the current ones. */
function asQuery(raw: Record<string, unknown>): Record<string, unknown> {
  const query: Record<string, unknown> = { version: QUERY_VERSION, ...raw };
  if (query.kind === "sql" && query.rqlVersion === undefined) query.rqlVersion = RQL_VERSION;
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

/** A query block before its console widget: what the model's text is written from. */
export type QueryShape =
  | Extract<ShownBlock, { kind: "number" }>
  | Omit<Extract<ShownBlock, { kind: "chart" }>, "console">
  | Omit<Extract<ShownBlock, { kind: "table" }>, "console">;

/** A query's capped result as one block of a kind: what query_monitoring answered, reshaped. */
export function shapeResult(
  want: "number" | "chart" | "table",
  title: string,
  result: unknown,
  extra: { chart?: "spark" | "line" | "bar"; href?: string; source: string; label?: string },
): QueryShape | null {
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
  const label = first?.measure ? MEASURES[first.measure as keyof typeof MEASURES]?.label : null;
  return label ? `Ratel · ${label.toLowerCase()}` : `Ratel · ${String(query.kind)}`;
}

const fmt = (value: number | null, unit: Unit | "text") =>
  unit === "text" ? String(value ?? "–") : formatMetric(value, unit);

/** What a query block shows, in words: the figures of the card, formatted as the card formats them. */
function describe(block: QueryShape): string | null {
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
  call: OperationCall,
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
  const answer = await call("query_monitoring", args, { forView: true });
  const data = ok(index, answer);
  const title = queryTitle(block.title, data);
  const href = typeof data.href === "string" ? data.href : undefined;
  const shown = shapeResult(block.kind, title, data.result, {
    chart: block.kind === "chart" ? block.chart : undefined,
    href,
    source: sourceOf(query),
  });
  if (!shown)
    throw undrawable(
      index,
      `A ${block.kind} block draws a metric or an RQL query; this query is of kind ${String(query.kind)}. Use query_monitoring for it.`,
    );
  let line = `${title}: ${describe(shown) ?? String(data.summary ?? "").trim()}`;
  if (block.kind === "number" && block.compare === "previous" && shown.kind === "number") {
    const span = window.until.getTime() - window.since.getTime();
    shown.items[0].goodWhen = goodWhen(query);
    const versus = `vs previous ${spanWords(span)}`;
    shown.items[0].versus = versus;
    const before = await call("query_monitoring", {
      query,
      since: iso(new Date(window.since.getTime() - span)),
      until: iso(window.since),
    });
    const previous = shapeResult("number", title, ok(index, before).result, { source: "" });
    const value = previous?.kind === "number" ? (previous.items[0].value ?? null) : null;
    shown.items[0].previous = value;
    const current = shown.items[0].value;
    // The change as the card writes it: points for a share, else percent.
    const change =
      current === null || value === null
        ? null
        : shown.items[0].unit === "ratio"
          ? pointChange(current, value)
          : percentChange(current, value);
    if (change) line += ` ${change.text} ${versus} (${fmt(value, shown.items[0].unit)}).`;
  }
  if (href) line += ` Open in Ratel: ${href}`;
  const widget = consoleWidget(answer, query, chart, title, data.result, window, projectId);
  return { block: { ...shown, console: widget } as ShownBlock, line };
}

/** Which way of a measure's change is good, as the Overview colours its stats: null for neither. */
function goodWhen(query: Record<string, unknown>): "up" | "down" | null {
  const measure = (query.measures as { measure?: string }[] | undefined)?.[0]?.measure;
  if (measure === "error_rate" || measure === "latency" || measure === "ttft") return "down";
  if (measure === "scorer_pass_rate" || measure === "scorer_average") return "up";
  return null;
}

/** "7 days", "24 hours": the length of a window, in words. */
function spanWords(ms: number): string {
  const days = Math.round(ms / 86_400_000);
  if (days >= 1) return days === 1 ? "day" : `${days} days`;
  const hours = Math.max(1, Math.round(ms / 3_600_000));
  return hours === 1 ? "hour" : `${hours} hours`;
}

/**
 * The widget the console would draw for this query: query_monitoring's own view when it gives one
 * (a metric query), else the query and its result, as a dashboard keeps a widget.
 */
function consoleWidget(
  answer: unknown,
  query: Record<string, unknown>,
  chart: string,
  title: string,
  result: unknown,
  window: { since: Date; until: Date },
  projectId: string,
): ConsoleWidget {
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
  // No view of its own: the query and its result, as a dashboard keeps the widget.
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
  call: OperationCall,
  projectId: string,
): Promise<{ block: ShownBlock; line: string }> {
  const data = ok(index, await call("get_run_summary", { traceId: block.traceId, maxSteps: 60 }));
  const totals = (data.totals ?? {}) as Partial<RunSummary["totals"]>;
  const steps: RunSummary["steps"] = ((data.steps as Data[] | undefined) ?? []).map((step) => ({
    id: String(step.spanId ?? ""),
    kind: (step.kind ?? "step") as RunSummary["steps"][number]["kind"],
    label: String(step.label ?? ""),
    title: String(step.title ?? ""),
    detail: (step.detail as string | null | undefined) ?? null,
    offsetMs: Number(step.offsetMs ?? 0),
    durationMs: Number(step.durationMs ?? 0),
    failed: step.failed === true,
    errorType: (step.errorType as string | undefined) ?? null,
  }));
  const traceId = String(data.traceId);
  const summary: RunSummary = {
    status: (data.status ?? "incomplete") as RunSummary["status"],
    startedAt: String(data.startedAt ?? ""),
    title: String(data.title ?? "Run"),
    ask: (data.ask as string | null | undefined) ?? null,
    answer: (data.answer as string | null | undefined) ?? null,
    ...(data.answerMissing ? { answerMissing: data.answerMissing as { reason: "aborted" } } : {}),
    contentCaptured: data.contentCaptured === true,
    steps,
    hiddenStepCount: Number(data.hiddenStepCount ?? 0),
    runError: (data.runError as string | null | undefined) ?? null,
    totals: {
      durationMs: totals.durationMs ?? 0,
      spanCount: totals.spanCount ?? 0,
      inputTokens: totals.inputTokens ?? 0,
      outputTokens: totals.outputTokens ?? 0,
      tokens: totals.tokens ?? (totals.inputTokens ?? 0) + (totals.outputTokens ?? 0),
      costUsd: totals.costUsd ?? 0,
      failedSpans: totals.failedSpans ?? 0,
      ...(totals.unpricedCalls ? { unpricedCalls: totals.unpricedCalls } : {}),
    },
  };
  const shown: ShownBlock = {
    kind: "run",
    traceId,
    summary,
    truncated: data.spansTruncated === true,
    href: traceHref(projectId, traceId),
    source: "Ratel · run",
  };
  const failed = steps.filter((step) => step.failed).length;
  return {
    block: shown,
    line: `Run ${summary.title} (${traceId}): ${summary.status}, ${steps.length + summary.hiddenStepCount} steps${failed ? `, ${failed} failed` : ""}${summary.runError ? `, error: ${summary.runError}` : ""}.`,
  };
}

async function resolveHealth(
  index: number,
  block: z.infer<typeof healthBlock>,
  call: OperationCall,
  projectId: string,
): Promise<{ block: ShownBlock; line: string }> {
  const result = await call(
    "get_agent_health",
    { windowDays: block.windowDays ?? 30, limit: 5 },
    { forView: true },
  );
  const data = ok(index, result);
  const view = (result as { view?: Data }).view as
    | {
        score: Omit<HealthScoreView, "parts"> | null;
        line: string;
        early?: boolean;
        progress?: EarlyProgress | null;
        rows: {
          title: string;
          about: string | null;
          points: number | null;
          tone: string;
          kind?: SignalKind;
          memberIds?: string[];
        }[];
      }
    | undefined;
  const rows = view?.rows ?? [];
  const shown: ShownBlock = {
    kind: "health",
    windowDays: Number(data.windowDays ?? block.windowDays ?? 30),
    score: view?.score
      ? { value: view.score.value, band: view.score.band, change: view.score.change ?? null }
      : null,
    reading: view?.score && Array.isArray(view.score.trend) ? view.score : null,
    early: view?.early === true,
    progress: view?.progress ?? null,
    coverage: (data.coverage as ReadingCoverage | undefined) ?? null,
    line: view?.line ?? "",
    issues: rows.slice(0, 3).map(({ title, about, points, tone, kind, memberIds }) => ({
      title,
      about,
      points,
      tone,
      kind: kind ?? null,
      issueId: memberIds?.[0] ?? null,
    })),
    more: Math.max(0, rows.length - 3),
    href: agentHealthHref(projectId, Number(data.windowDays ?? 30) as WindowDays),
    source: "Ratel · Agent health",
  };
  const score = shown.score ? `score ${shown.score.value} (${shown.score.band})` : "no score yet";
  return {
    block: shown,
    line: `Agent health, ${shown.windowDays} days: ${score}. ${shown.line} Top issues: ${shown.issues.map((issue) => issue.title).join("; ") || "none"}.`,
  };
}

/** A dashboard widget as get_dashboard's view gives it. */
export interface ViewWidget {
  name?: string;
  layout: { x: number; y: number; w: number; h: number };
  widget?: { title: string; chart: string; query: Record<string, unknown> };
  result: unknown;
}

/**
 * A number widget's figure, read as the console's number widget reads it: a metric, or an RQL text
 * kept with its metric form, whose unit is its measure's. A hand-written RQL number takes the unit
 * of its column's name, as an RQL block does.
 */
function widgetFigure(entry: ViewWidget, range: { from: string; to: string }): NumberItem | null {
  const widget = entry.widget;
  if (widget?.chart !== "number" || !entry.result) return null;
  const query = widget.query as unknown as Query;
  const result = entry.result as QueryResult;
  const label = widget.title || entry.name || "Number";
  const form = query.kind === "sql" ? query.form : undefined;
  const metric = query.kind === "metric" ? query : form ? metricOfForm(form) : null;
  if (metric) {
    const read =
      result.kind === "metric"
        ? result
        : result.kind === "sql" && form
          ? formAsMetric(result, form, "number", rangeWindow(range))
          : null;
    if (!read) return null;
    const unit = getMetric(metric.measures[0]?.measure)?.unit ?? "number";
    return { label, value: read.series[0]?.total ?? null, unit };
  }
  const shaped = shapeResult("number", label, result, { source: "" });
  return shaped?.kind === "number" ? (shaped.items[0] ?? null) : null;
}

/** A dashboard's first number widgets, in reading order: what its block shows inline. */
export function dashboardFigures(view: {
  range: { from: string; to: string };
  widgets: ViewWidget[];
}): NumberItem[] {
  return [...view.widgets]
    .sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x)
    .map((entry) => widgetFigure(entry, view.range))
    .filter((item): item is NumberItem => item !== null)
    .slice(0, 4);
}

async function resolveDashboard(
  index: number,
  block: z.infer<typeof dashboardBlock>,
  call: OperationCall,
): Promise<{ block: ShownBlock; line: string }> {
  const result = await call("get_dashboard", { dashboardId: block.dashboardId }, { forView: true });
  const data = ok(index, result);
  const view = (result.ok ? result.view : undefined) as
    | { name: string; href: string; range: { from: string; to: string }; widgets: ViewWidget[] }
    | undefined;
  if (!view) throw undrawable(index, "get_dashboard gave no dashboard to draw.");
  const first = dashboardFigures(view);
  const shown: ShownBlock = {
    kind: "dashboard",
    name: view.name,
    widgetCount: view.widgets.length,
    first,
    href: view.href,
    source: "Ratel · dashboard",
    console: view as unknown as Record<string, unknown>,
  };
  return {
    block: shown,
    line: `Dashboard ${shown.name}, ${shown.widgetCount} widgets. ${String(data.summary ?? "")
      .split("\n")
      .slice(1, 5)
      .join(" ")} Open in Ratel: ${shown.href}`,
  };
}

/**
 * The cards that ask for the person: open, with an action left (list_agent_cards orders them), and
 * not Ratel's own (`setup`), which waits for no decision.
 */
async function resolveCards(
  index: number,
  block: z.infer<typeof cardsBlock>,
  call: OperationCall,
  projectId: string,
): Promise<{ block: ShownBlock; line: string }> {
  const data = ok(index, await call("list_agent_cards", {}));
  const open = ((data.cards as Data[] | undefined) ?? []).filter(
    (card) =>
      card.status === "open" &&
      Array.isArray(card.actions) &&
      card.actions.length > 0 &&
      !card.setup,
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

/** The next step of a server, as its page names it. */
const SETUP_LINES: Record<NonNullable<ServerEvalView["setup"]["step"]>, string> = {
  settings: "Next: check the settings.",
  build: "Next: build the image.",
  tools: "Next: read the tools.",
  eval: "Next: make the first eval.",
  done: "The page of the server says why.",
};

/** The evals of an MCP server, as its page shows them. The names of its tools stay out of the line. */
async function resolveServer(
  index: number,
  block: z.infer<typeof serverBlock>,
  call: OperationCall,
  projectId: string,
): Promise<{ block: ShownBlock; line: string }> {
  const result = await call("evals_server_get", { serverId: block.serverId });
  const server = ok(index, result) as unknown as ServerEvalView;
  const refused = server.hosts.filter(stopsRun).length;
  const unset = server.secrets.filter(({ set }) => !set).length;
  const image = server.image.building
    ? "building"
    : server.image.readyVersionId
      ? "ready"
      : (server.image.newest?.status ?? "none");
  const ready = !server.problem && image === "ready" && refused === 0 && unset === 0;
  const evals = server.evals.slice(0, 4).map(({ name, kind }) => ({
    name,
    kind: kind === "mcp_task" ? "Agent task" : "Direct calls",
  }));
  const shown: ShownBlock = {
    kind: "server",
    title: server.name,
    ready,
    line: ready
      ? "Evals can run."
      : (server.problem?.message ??
        `Evals cannot run yet. ${SETUP_LINES[server.setup.step ?? "done"]}`),
    evals,
    moreEvals: server.evals.length - evals.length,
    facts: [
      { label: "Image", value: image, bad: image === "failed" },
      { label: "Tools", value: String(server.tools.length), bad: false },
      { label: "Refused hosts", value: String(refused), bad: refused > 0 },
      { label: "Secrets with no value", value: String(unset), bad: unset > 0 },
    ],
    href: mcpServerHref(projectId, block.serverId),
    source: "Ratel · Evals",
  };
  const facts = shown.facts.map(({ label, value }) => `${label.toLowerCase()} ${value}`).join(", ");
  return {
    block: shown,
    line: `MCP server ${server.name}: ${shown.line} ${server.evals.length} evals, ${facts}.`,
  };
}

/** The Spend stat of the Overview and what it paid for, from get_overview's metrics. */
async function resolveSpend(
  index: number,
  block: z.infer<typeof spendBlock>,
  call: OperationCall,
  projectId: string,
): Promise<{ block: ShownBlock; line: string }> {
  const range = block.range ?? "30d";
  const data = ok(index, await call("get_overview", { widget: "metrics", range }));
  const metrics = data.metrics as
    | { unpricedCalls?: number; costSplit?: CostSplit | { failed: true } | null }
    | undefined;
  const split = metrics?.costSplit;
  if (!split || "failed" in split) throw undrawable(index, "The spend did not load.");
  const unpricedCalls = metrics?.unpricedCalls ?? 0;
  const shown: ShownBlock = {
    kind: "spend",
    days: Number.parseInt(range, 10),
    split,
    unpricedCalls,
    href: `${projectRoot(projectId)}?peek=${CONTEXT_PEEK}`,
    source: "Ratel · spend",
  };
  const total = spendTotal(split);
  const parts = spendParts(split).map(({ label, usd, share }) =>
    usd === null
      ? `${label.toLowerCase()} not reported`
      : `${label.toLowerCase()} ${formatMoney(usd)}${share === null ? "" : ` (${formatSharePercent(share)})`}`,
  );
  return {
    block: shown,
    line: [
      `Spend, last ${shown.days} days: ${costLabel(total, unpricedCalls)}.`,
      ...(total > 0 ? [`It paid for: ${parts.join(", ")}.`] : []),
      ...(unpricedCalls > 0
        ? [`${unpricedCalls} model calls have no price: set one in Settings › Model pricing.`]
        : []),
    ].join(" "),
  };
}

/** Resolve every block, in order; the first one that fails fails the whole call. */
export async function resolveShow(
  params: ShowParams,
  call: OperationCall,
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
        case "server":
          return resolveServer(index, block, call, projectId);
        case "spend":
          return resolveSpend(index, block, call, projectId);
      }
    }),
  );
  const count = resolved.length;
  const summary = [
    `The person now sees a Ratel card${params.title ? ` "${params.title}"` : ""} with ${count} ${count === 1 ? "block" : "blocks"}, right above your next sentence. It shows these figures; explain what they mean, do not repeat them:`,
    ...resolved.map(({ line }) => `- ${line}`),
  ].join("\n");
  return {
    summary,
    lines: resolved.map(({ line }) => line),
    blocks: resolved.map(({ block }) => block),
  };
}
