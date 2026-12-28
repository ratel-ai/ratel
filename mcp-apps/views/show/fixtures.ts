/**
 * Scenarios of the `show` card. Query blocks go through the server's own shaping (shapeResult)
 * from results shaped as query_monitoring answers them, so the view reads what the server would
 * send. Figures are made up, in the Site Copilot seed's style.
 */

import type { MetricQuery } from "@/lib/contracts/query";
import { VIEW_META_KEY } from "@/lib/mcp/apps/types";
import {
  dashboardFigures,
  type ShownBlock,
  shapeResult,
  type ViewWidget,
} from "@/lib/mcp/show/blocks";
import type { MetricChartKind } from "@/lib/views/dashboards/types";
import { formOf, formWidget } from "@/lib/views/dashboards/widget";
import { okResult, type ViewFixture, type ViewFixtures } from "../../shell/types";
import healthFixtures from "./health/fixtures";

const PROJECT = "3f1c9a52-7d4e-4b8a-9c11-5e2d6f0a8b73";
const DAY = 86_400_000;
const today = Date.UTC(2026, 11, 16);
const days = (n: number) =>
  Array.from({ length: n }, (_, i) => new Date(today - (n - 1 - i) * DAY).toISOString());
const explore = `/project/${PROJECT}/explore?panels=…`;

function metric(
  unit: string,
  buckets: string[],
  series: { groups?: string[]; values: number[] }[],
) {
  return {
    kind: "metric",
    unit,
    bucket: "day",
    buckets,
    series: series.map(({ groups = [], values }) => ({
      groups: groups.map((value) => ({ value })),
      total: values.reduce((a, b) => a + b, 0),
      samples: 100,
      values,
    })),
  };
}

function shaped(
  want: "number" | "chart" | "table",
  title: string,
  result: unknown,
  extra: { chart?: "spark" | "line" | "bar"; source: string; query?: Record<string, unknown> },
): ShownBlock {
  const block = shapeResult(want, title, result, { ...extra, href: explore });
  if (!block) throw new Error(`fixture ${title} does not shape`);
  if (block.kind === "number") return block;
  // The console's own widget, as show_server builds it from query_monitoring's view.
  if (!extra.query) throw new Error(`fixture ${title} needs its query`);
  {
    const chart = want === "table" ? "table" : extra.chart === "bar" ? "bar" : "line";
    const widget =
      extra.query.kind === "sql"
        ? { title, query: extra.query, chart }
        : formWidget(formOf(extra.query as unknown as MetricQuery), chart as MetricChartKind);
    return {
      ...block,
      console: {
        projectId: PROJECT,
        range: {
          preset: "exact",
          from: "2026-12-09T00:00:00.000Z",
          to: "2026-12-16T00:00:00.000Z",
        },
        filters: {},
        widget: widget as { title: string; query: Record<string, unknown>; chart: string },
        result,
      },
    } as ShownBlock;
  }
}

/** The result as the operation answers it: the summary the agent reads, the blocks in _meta. */
function card(
  blocks: ShownBlock[],
  input: Record<string, unknown>,
  lines: string[],
  title: string | null = null,
): ViewFixture {
  const summary = [
    `The person now sees a Ratel card${title ? ` "${title}"` : ""} with ${blocks.length} ${blocks.length === 1 ? "block" : "blocks"}, right above your next sentence. It shows these figures; explain what they mean, do not repeat them:`,
    ...lines.map((line) => `- ${line}`),
  ].join("\n");
  return {
    tool: "show",
    input,
    result: okResult(
      { summary, title },
      { view: { kind: "show", projectId: PROJECT, title, blocks } },
    ),
  };
}

// ------------------------------------------------------------ one figure

const costQuery = { kind: "metric", measures: [{ measure: "cost", aggregation: "sum" }] };
const cost = shaped(
  "number",
  "Cost, last 7 days",
  metric("usd", days(7), [{ values: [52.1, 48.3, 61.4, 66.2, 59.8, 63.0, 61.5] }]),
  {
    source: "Ratel · cost",
  },
);
if (cost.kind === "number") cost.items[0].previous = 368.13;

const costCard = card(
  [cost],
  {
    blocks: [{ kind: "number", title: "Cost, last 7 days", query: costQuery, compare: "previous" }],
  },
  ["Cost, last 7 days: $412.30. +12% vs previous 7 days. Open in Ratel: …"],
);

// ------------------------------------------------------------ small cards

const errorSpark = shaped(
  "chart",
  "Failed runs, last 7 days",
  metric("ratio", days(7), [{ values: [0.021, 0.019, 0.024, 0.018, 0.022, 0.081, 0.092] }]),
  {
    chart: "spark",
    source: "Ratel · error rate",
    query: {
      version: 1,
      kind: "metric",
      measures: [{ measure: "error_rate", aggregation: "rate" }],
      dimensions: [],
      filters: {},
    },
  },
);

/** A step of the run fixture, as get_run_summary lists it. */
function step(
  id: number,
  kind: "model" | "tool" | "search",
  title: string,
  offsetMs: number,
  durationMs: number,
  failed = false,
) {
  const label = { model: "Model call", tool: "Tool call", search: "Search" }[kind];
  return {
    id: `s${id}`,
    kind,
    label,
    title,
    detail: kind === "model" ? "5,230 tokens" : null,
    offsetMs,
    durationMs,
    failed,
    errorType: failed ? "502 Bad Gateway" : null,
  };
}

const run: ShownBlock = {
  kind: "run",
  traceId: "0257d3a1c9e84b7f",
  summary: {
    status: "failed",
    startedAt: "2026-12-15T09:12:44Z",
    title: "orders.lookup · refund for order 48213",
    ask: "Refund order 48213, the customer was charged twice.",
    answer: null,
    contentCaptured: true,
    steps: [
      step(1, "model", "Plan the reply", 0, 2_900),
      step(2, "tool", "get_order", 2_950, 640),
      step(3, "model", "Decide the refund", 3_620, 2_310),
      step(4, "search", "refund policy", 5_960, 1_120),
      step(5, "model", "Write the call", 7_110, 1_980),
      step(6, "tool", "refund_payment", 9_120, 6_020, true),
      step(7, "model", "Apologize", 15_180, 3_060),
    ],
    hiddenStepCount: 0,
    runError: "refund_payment: 502 Bad Gateway from payments-api",
    totals: {
      durationMs: 18_240,
      spanCount: 9,
      inputTokens: 31_400,
      outputTokens: 5_223,
      tokens: 36_623,
      costUsd: 0.1104,
      failedSpans: 1,
    },
  },
  truncated: false,
  href: `/project/${PROJECT}/traces/0257d3a1c9e84b7f`,
  source: "Ratel · run",
};

const byTool = shaped(
  "table",
  "Failed runs by tool, yesterday",
  {
    kind: "sql",
    columns: [
      { name: "tool", type: "String" },
      { name: "failed_runs", type: "UInt64" },
      { name: "error_rate", type: "Float64" },
    ],
    rows: [
      ["refund_payment", 13, 0.62],
      ["get_order", 2, 0.01],
      ["search_kb", 1, 0.004],
    ],
    truncated: false,
  },
  {
    source: "Ratel · RQL",
    query: {
      version: 1,
      kind: "sql",
      rqlVersion: 1,
      text: "select tool, countIf(failed) as failed_runs, avgIf(failed) as error_rate from steps where kind = 'tool' group by tool order by failed_runs desc",
    },
  },
);

const sparkCard = card(
  [errorSpark],
  {
    blocks: [
      {
        kind: "chart",
        chart: "spark",
        title: "Failed runs, last 7 days",
        query: {
          kind: "metric",
          measures: [{ measure: "error_rate", aggregation: "rate" }],
          bucket: "day",
        },
      },
    ],
  },
  ["Failed runs, last 7 days: 9.2% on the last day, 2.1% a week ago."],
);
const runCard = card([run], { blocks: [{ kind: "run", traceId: "0257d3a1c9e84b7f" }] }, [
  "Run orders.lookup (0257d3a1c9e84b7f): error, 7 steps, 1 failed, error: refund_payment: 502 Bad Gateway.",
]);
const tableCard = card(
  [byTool],
  {
    blocks: [
      {
        kind: "table",
        title: "Failed runs by tool, yesterday",
        query: { kind: "sql", text: "select …" },
      },
    ],
  },
  ["Failed runs by tool, yesterday: 3 rows of 3 columns: tool, failed_runs, error_rate."],
);

// ------------------------------------------------------------ a chart and a dashboard

const agents = ["support-agent", "billing-agent", "triage-agent"];
const d30 = days(30);
const wave = (base: number, amp: number, phase: number) =>
  d30.map(
    (_, i) => Math.round((base + amp * Math.sin(i / 3 + phase) + i * base * 0.01) * 100) / 100,
  );
const perAgent = metric(
  "usd",
  d30,
  agents.map((agent, i) => ({ groups: [agent], values: wave([40, 13, 4][i], [8, 3, 1][i], i) })),
);
const totalCost = perAgent.series.reduce((sum, s) => sum + (s.total ?? 0), 0);

/** A dashboard widget as get_dashboard's view gives it: RQL with its metric form, and its result. */
function viewWidget(
  title: string,
  chart: MetricChartKind,
  query: { measure: string; aggregation: string; dimensions?: string[] },
  result: unknown,
  [x, y, w, h]: readonly [number, number, number, number],
): ViewWidget {
  const metricQuery = {
    version: 1,
    kind: "metric",
    measures: [{ measure: query.measure, aggregation: query.aggregation }],
    dimensions: query.dimensions ?? [],
    filters: {},
  } as unknown as MetricQuery;
  const widget = formWidget(formOf(metricQuery), chart) as ViewWidget["widget"] & object;
  return { name: title, layout: { x, y, w, h }, widget: { ...widget, title }, result };
}

const total = (unit: string, value: number) =>
  metric(unit, d30, [{ values: d30.map(() => value / 30) }]);
const dashboardView = {
  kind: "dashboard",
  projectId: PROJECT,
  name: "Cost per agent",
  href: `/project/${PROJECT}/dashboards/d77c1f0e`,
  range: { preset: "30d", from: "2026-11-16", to: "2026-12-16" },
  filters: {},
  widgets: [
    viewWidget(
      "Cost",
      "number",
      { measure: "cost", aggregation: "sum" },
      total("usd", totalCost),
      [0, 0, 3, 3],
    ),
    viewWidget(
      "Runs",
      "number",
      { measure: "trace_count", aggregation: "count" },
      total("count", 18_204),
      [3, 0, 3, 3],
    ),
    viewWidget(
      "Tokens",
      "number",
      { measure: "tokens", aggregation: "sum" },
      total("tokens", 41_200_000),
      [6, 0, 3, 3],
    ),
    viewWidget(
      "p95 latency",
      "number",
      { measure: "latency", aggregation: "p95" },
      total("ms", 4_200),
      [9, 0, 3, 3],
    ),
    viewWidget(
      "Cost per day, per agent",
      "line",
      { measure: "cost", aggregation: "sum", dimensions: ["agent"] },
      perAgent,
      [0, 3, 8, 7],
    ),
    viewWidget(
      "Cost by agent",
      "table",
      { measure: "cost", aggregation: "sum", dimensions: ["agent"] },
      perAgent,
      [8, 3, 4, 7],
    ),
  ],
};

const dashboard: ShownBlock = {
  kind: "dashboard",
  name: dashboardView.name,
  widgetCount: dashboardView.widgets.length,
  first: dashboardFigures(dashboardView),
  href: dashboardView.href,
  source: "Ratel · dashboard",
  console: dashboardView,
};
const dashboardCard = card(
  [dashboard],
  { blocks: [{ kind: "dashboard", dashboardId: "d77c1f0e-…" }] },
  ["Dashboard Cost per agent, 6 widgets. Open in Ratel: …"],
);

// ------------------------------------------------------------ the tallest card the rules allow

// A real health reading, so the card is the console's Health score card.
const reading = (healthFixtures["many-issues"]!.result as { _meta: Record<string, unknown> })._meta[
  VIEW_META_KEY
] as {
  score: NonNullable<Extract<ShownBlock, { kind: "health" }>["reading"]>;
  line: string;
  rows: {
    title: string;
    about: string | null;
    points: number | null;
    tone: string;
    kind: never;
    memberIds: string[];
  }[];
};
const health: ShownBlock = {
  kind: "health",
  windowDays: 7,
  score: { value: reading.score.value, band: reading.score.band, change: reading.score.change },
  reading: reading.score,
  early: false,
  progress: null,
  coverage: null,
  line: reading.line,
  issues: reading.rows.slice(0, 3).map(({ title, about, points, tone, kind, memberIds }) => ({
    title,
    about,
    points,
    tone,
    kind,
    issueId: memberIds[0] ?? null,
  })),
  more: Math.max(0, reading.rows.length - 3),
  href: `/project/${PROJECT}/health?days=7`,
  source: "Ratel · Agent health",
};
const four = shaped("number", "Runs", metric("count", ["x"], [{ values: [18_204] }]), {
  source: "Ratel · traces",
});
const worst = card(
  [
    {
      kind: "number",
      title: "This week",
      items: [
        { label: "Runs", value: 18_204, unit: "count", previous: 16_990 },
        { label: "Cost", value: 412.3, unit: "usd", previous: 368.13 },
        { label: "Error rate", value: 0.092, unit: "ratio", previous: 0.021 },
        { label: "p95 latency", value: 18_240, unit: "ms", previous: 12_100 },
      ],
      source: four.source,
      href: explore,
    },
    byTool.kind === "table"
      ? {
          ...byTool,
          rows: [...byTool.rows, ["lookup_user", 1, 0.003], ["send_email", 0, 0]],
          more: 7,
        }
      : byTool,
    health,
  ],
  {
    title: "Support agent, this week",
    blocks: [{ kind: "number" }, { kind: "table" }, { kind: "health" }],
  },
  ["…"],
  "Support agent, this week",
);

const perAgentChart = shaped("chart", "Cost per day, per agent", perAgent, {
  chart: "line",
  source: "Ratel · cost",
  query: {
    version: 1,
    kind: "metric",
    measures: [{ measure: "cost", aggregation: "sum" }],
    dimensions: ["agent"],
    filters: {},
  },
});

const fixtures: ViewFixtures = {
  number: costCard,
  spark: sparkCard,
  chart: card([perAgentChart], { blocks: [{ kind: "chart", chart: "line" }] }, [
    "Cost per day, per agent: …",
  ]),
  table: tableCard,
  run: runCard,
  dashboard: dashboardCard,
  health: card([health], { blocks: [{ kind: "health" }] }, ["Agent health…"]),
  server: card(
    [
      {
        kind: "server",
        title: "orders",
        ready: false,
        line: "Evals cannot run yet. The page of the server says why.",
        evals: [
          { name: "Orders: direct calls", kind: "Direct calls" },
          { name: "Refund rules", kind: "Direct calls" },
        ],
        moreEvals: 0,
        facts: [
          { label: "Image", value: "ready", bad: false },
          { label: "Tools", value: "5", bad: false },
          { label: "Refused hosts", value: "1", bad: true },
          { label: "Secrets with no value", value: "0", bad: false },
        ],
        href: `/project/${PROJECT}/evals`,
        source: "Ratel · Evals",
      },
    ],
    { blocks: [{ kind: "server" }] },
    ["MCP server orders…"],
  ),
  spend: card(
    [
      {
        kind: "spend",
        days: 30,
        split: {
          cacheReadCost: 61.2,
          cacheWriteCost: 222.64,
          uncachedInputCost: 45.35,
          outputCost: 83.11,
          unsplitCost: 0,
        },
        unpricedCalls: 128,
        href: `/project/${PROJECT}?peek=context`,
        source: "Ratel · spend",
      },
    ],
    { blocks: [{ kind: "spend" }] },
    ["Spend, last 30 days…"],
  ),
  "spend, unpriced": card(
    [
      {
        kind: "spend",
        days: 30,
        split: {
          cacheReadCost: null,
          cacheWriteCost: null,
          uncachedInputCost: 0,
          outputCost: 0,
          unsplitCost: 0,
        },
        unpricedCalls: 42,
        href: `/project/${PROJECT}?peek=context`,
        source: "Ratel · spend",
      },
    ],
    { blocks: [{ kind: "spend" }] },
    ["Spend, last 30 days: Unpriced"],
  ),
  "three numbers": card(
    [
      cost,
      errorSpark,
      shaped(
        "number",
        "p95 latency, last 7 days",
        metric("ms", days(7), [{ values: [2100, 2240, 2180, 2300, 2900, 4100, 3800] }]),
        { source: "Ratel · latency" },
      ),
    ],
    { blocks: [{ kind: "number" }, { kind: "chart", chart: "spark" }, { kind: "number" }] },
    ["Cost…", "Failed runs…", "p95 latency…"],
    "Support agent, last 7 days",
  ),
  "health and three numbers": card(
    [
      health,
      cost,
      errorSpark,
      shaped(
        "number",
        "p95 latency, last 7 days",
        metric("ms", days(7), [{ values: [2100, 2240, 2180, 2300, 2900, 4100, 3800] }]),
        { source: "Ratel · latency" },
      ),
    ],
    {
      blocks: [
        { kind: "health" },
        { kind: "number" },
        { kind: "chart", chart: "spark" },
        { kind: "number" },
      ],
    },
    ["Agent health…", "Cost…", "Failed runs…", "p95 latency…"],
    "Agent health and the week",
  ),
  "health and spark": card(
    [health, errorSpark],
    { blocks: [{ kind: "health" }, { kind: "chart", chart: "spark" }] },
    ["Agent health…", "Failed runs…"],
    "Agent health and where the errors are",
  ),
  "tallest card": worst,
  loading: {
    tool: "show",
    input: { blocks: [{ kind: "number" }, { kind: "chart", chart: "spark" }] },
  },
};

export default fixtures;
