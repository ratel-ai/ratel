/**
 * PROTOTYPE (show): the demo server of `show`, for a client that shows views, without a database.
 *
 * It is the real server (createRatelMcpServer) with the real `show` tool and view; the operations
 * `show` reads (query_monitoring, get_run_summary, get_agent_health, get_dashboard, plus list_traces
 * and list_dashboards to find ids) are fakes that answer with made-up figures in the shape the real
 * ones answer. With `stage`, the server also keeps the cards (memory-cards.ts) in this process.
 * Used by show-server.mts (stdio), show-http.mts (Streamable HTTP) and by the harness's /stage page
 * (in memory).
 */
// zod is a dependency of web, not of this package.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { MetricQuery } from "@/lib/contracts/query";
import { buildMcpAppCatalog } from "@/lib/mcp/apps/catalog";
import { VIEW_META_KEY } from "@/lib/mcp/apps/types";
import { McpOperationError } from "@/lib/mcp/errors";
import { mapShapesOperations } from "@/lib/mcp/operations/map-shapes";
import { showOperations } from "@/lib/mcp/operations/show";
import { buildRegistry, defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { createRatelMcpServer } from "@/lib/mcp/server";
import type { ShowCards } from "@/lib/mcp/show/cards";
import type { MetricChartKind } from "@/lib/views/dashboards/types";
import { formOf, formWidget } from "@/lib/views/dashboards/widget";
import { z } from "../../web/node_modules/zod/index.js";
import { buildView } from "../scripts/build.mjs";
import { KINDS } from "../views/show/dashboard/fixtures";
import healthFixtures from "../views/show/health/fixtures";
import { memoryShowCards } from "./memory-cards";

export const PROJECT = "3f1c9a52-7d4e-4b8a-9c11-5e2d6f0a8b73";
const DAY = 86_400_000;
// Typed as the registry wants: this zod is the same package, reached through web.
const loose = z
  .object({ projectId: z.string().optional() })
  .passthrough() as unknown as McpOperation["params"];

function days(since: Date, until: Date): string[] {
  const out: string[] = [];
  for (
    let t = Date.UTC(since.getUTCFullYear(), since.getUTCMonth(), since.getUTCDate());
    t <= until.getTime();
    t += DAY
  )
    out.push(new Date(t).toISOString());
  return out;
}

const UNITS: Record<string, string> = {
  cost: "usd",
  error_rate: "ratio",
  latency: "ms",
  trace_count: "count",
  tokens: "tokens",
};
const BASE: Record<string, number> = {
  cost: 58,
  error_rate: 0.021,
  latency: 4200,
  trace_count: 2600,
  tokens: 5_900_000,
};

/** The project agent's cards, in cardDto's shape; resolve_agent_card changes them in this process. */
const DEMO_CARDS: Record<string, unknown>[] = [];
/** The test of a fix, which its card draws as a ring. */
const DEMO_TEST = Array.from({ length: 20 }, (_, index) => ({
  name: `Refund ask ${index + 1}`,
  state: index < 6 ? "fixed" : "pass",
}));
{
  const at = new Date(Date.now() - 40 * 60_000).toISOString();
  const base = {
    outcome: null,
    why: null,
    visual: null,
    findings: 0,
    resolution: null,
    feedback: null,
    failure: null,
    myState: null,
    links: [],
    createdAt: at,
    updatedAt: at,
    effects: [],
  };
  DEMO_CARDS.push(
    {
      ...base,
      id: "card-refund-fix",
      kind: "proposal",
      status: "open",
      severity: "medium",
      title: "Check eligibility before promising a refund",
      summary: "The agent promised 6 refunds after the 30-day window. One new line stops it.",
      evidence: [{ label: "Failed runs", value: "6" }],
      visual: [{ type: "fix", fixId: "prompt:demo" }],
      fix: {
        fixId: "prompt:demo",
        kindLabel: "Prompt",
        task: null,
        stage: { code: "ready", label: "Ready to apply", tone: "ready" },
        eval: {
          caption: "Eval · Refunds",
          before: 14,
          after: 20,
          total: 20,
          fixed: 6,
          regressed: 0,
          cells: DEMO_TEST,
          more: 0,
        },
        live: null,
        attention: [],
      },
      action: {
        operationId: "decide_fix_request",
        params: { requestId: "demo", outcome: "approved" },
      },
      threadId: "thread-0",
      threadHref: `/project/${PROJECT}/agent?thread=thread-0`,
      actions: ["accept", "reject", "defer"],
      origin: { kind: "routine", name: "Daily health check", trigger: "schedule", event: null, at },
      seen: "k0",
    },
    {
      ...base,
      id: "card-retry-refund",
      kind: "proposal",
      status: "open",
      severity: "high",
      title: "Retry refund_payment on a 502",
      summary:
        "refund_payment failed 13 times this week, each on a 502 from payments-api that a retry would have passed.",
      why: "13 of 21 failed runs end on this error; the agent gives up instead of trying again.",
      evidence: [
        { label: "Failed runs", value: "13 this week" },
        { label: "Error", value: "502 Bad Gateway from payments-api" },
      ],
      action: {
        operationId: "change_alert",
        params: { name: "refund_payment 502s", threshold: 5, window: "1h" },
      },
      threadId: "thread-1",
      threadHref: `/project/${PROJECT}/agent?thread=thread-1`,
      actions: ["accept", "reject", "defer"],
      origin: { kind: "routine", name: "Daily health check", trigger: "schedule", event: null, at },
      seen: "k1",
    },
    {
      ...base,
      id: "card-search-timeout",
      kind: "proposal",
      status: "open",
      severity: "medium",
      title: "Lower the search_kb timeout to 4 s",
      summary:
        "search_kb waits up to 30 s; its slowest 5% take 12 s and the agent answers without them anyway.",
      evidence: [{ label: "p95", value: "12.1 s" }],
      action: {
        operationId: "change_trace_property",
        params: { tool: "search_kb", timeoutMs: 4000 },
      },
      threadId: "thread-2",
      threadHref: `/project/${PROJECT}/agent?thread=thread-2`,
      actions: ["accept", "reject", "defer"],
      origin: { kind: "request", text: "Why is search so slow?", by: "You", at },
      seen: "k2",
    },
    {
      ...base,
      id: "card-cost-up",
      kind: "notification",
      status: "open",
      severity: "info",
      title: "Cost is up 18% this week",
      summary: "claude-sonnet-5-5 calls from support-agent grew from 1.2K to 1.6K a day.",
      evidence: [{ label: "Cost", value: "$505.41, +18%" }],
      action: null,
      threadId: "thread-3",
      threadHref: `/project/${PROJECT}/agent?thread=thread-3`,
      actions: ["ack", "skip", "defer"],
      origin: { kind: "routine", name: "Weekly cost review", trigger: "schedule", event: null, at },
      seen: "k3",
    },
  );
}

/** The aggregation query_monitoring fills in when a query leaves it out. */
const AGGREGATION: Record<string, string> = {
  cost: "sum",
  error_rate: "rate",
  latency: "p95",
  trace_count: "count",
  tokens: "sum",
};

/** The console's widget for a query, as query_monitoring's view gives it; null when it cannot be built. */
function consoleWidget(query: Record<string, unknown>, chart: string) {
  const measures = (
    (query.measures as { measure: string; aggregation?: string }[] | undefined) ?? []
  ).map((m) => ({
    ...m,
    aggregation: m.aggregation ?? AGGREGATION[m.measure] ?? "count",
  }));
  try {
    return formWidget(
      formOf({
        version: 1,
        dimensions: [],
        filters: {},
        ...query,
        measures,
      } as unknown as MetricQuery),
      chart as MetricChartKind,
    );
  } catch {
    return null;
  }
}

/** The made-up values of each dimension a demo query may group by, the largest first. */
const GROUP_VALUES: Record<string, string[]> = {
  agent: ["support-agent", "billing-agent", "triage-agent"],
  model: ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5"],
  tool: ["refund_payment", "get_order", "search_kb", "send_email"],
  service: ["api", "worker"],
  environment: ["production", "staging"],
  task: ["refund", "order status", "billing question"],
  finish_reason: ["end_turn", "tool_use", "max_tokens"],
  other: ["a", "b", "c"],
};
const GROUP_SHARES = [0.58, 0.24, 0.12, 0.06];

/** The first dimension a metric query groups by (`dimensions`, or `groupBy`), or null. */
function groupedBy(query: Record<string, unknown>): string | null {
  const first = Array.isArray(query.dimensions) ? query.dimensions[0] : query.groupBy;
  if (first === undefined || first === null) return null;
  const name = typeof first === "string" ? first : "other";
  return name in GROUP_VALUES ? name : "other";
}

/** A metric as query_monitoring answers it: one series, or one per value of its first dimension. */
function metricAnswer(query: Record<string, unknown>, since: Date, until: Date) {
  const measure = ((query.measures as { measure: string }[] | undefined)?.[0]?.measure ??
    "trace_count") as string;
  const unit = UNITS[measure] ?? "count";
  const base = BASE[measure] ?? 100;
  const buckets = days(since, until);
  const spike = measure === "error_rate";
  const values = (scale: number) =>
    buckets.map((_, i) => {
      const last = buckets.length - 1 - i;
      if (spike && last < 2) return [0.092, 0.081][last];
      return Math.round(base * scale * (1 + 0.12 * Math.sin(i / 2) + 0.01 * i) * 10_000) / 10_000;
    });
  const by = groupedBy(query);
  const series = by
    ? GROUP_VALUES[by].map((value, i) => ({
        groups: [{ value }],
        scale: GROUP_SHARES[i],
      }))
    : [{ groups: [] as { value: string }[], scale: 1 }];
  const ratio = unit === "ratio" || unit === "ms";
  return {
    kind: "metric",
    unit,
    bucket: "day",
    buckets,
    series: series.map(({ groups, scale }) => {
      const v = values(scale);
      const total = ratio ? v[v.length - 1] : v.reduce((a, b) => a + b, 0);
      return { groups, total: Math.round(total * 100) / 100, samples: 1000, values: v };
    }),
  };
}

function sqlAnswer(text: string) {
  if (/tool/i.test(text))
    return {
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
    };
  return {
    kind: "sql",
    columns: [{ name: "runs", type: "UInt64" }],
    rows: [[18204]],
    truncated: false,
  };
}

/** The demo dashboard's widgets: list_dashboards counts them, get_dashboard draws them. */
const DASHBOARD_LAYOUTS: Record<string, { x: number; y: number; w: number; h: number }> = {
  number: { x: 0, y: 0, w: 4, h: 3 },
  bar: { x: 4, y: 0, w: 8, h: 6 },
  line: { x: 0, y: 3, w: 4, h: 6 },
  table: { x: 0, y: 9, w: 12, h: 6 },
};

/** Made-up runs of a support agent, in agreement with the health fixture's issues (demo-runs.json). */
interface DemoStep {
  kind: "model" | "tool" | "search";
  title: string;
  durationMs: number;
  failed: boolean;
  errorType?: string;
  detail: string | null;
  tokensIn?: number;
  tokensOut?: number;
}
interface DemoRun {
  traceId: string;
  agent: string;
  title: string;
  startedAt: string;
  ask: string;
  answer: string | null;
  status: "ok" | "failed";
  runError: string | null;
  steps: DemoStep[];
}
const DEMO_RUNS: DemoRun[] = JSON.parse(
  readFileSync(new URL("./demo-runs.json", import.meta.url), "utf8"),
);
const STEP_LABEL = { model: "Model call", tool: "Tool call", search: "Search" } as const;

/** A run as get_run_summary answers (operations/runs.ts): steps one after the other, totals summed. */
function runSummary(run: DemoRun) {
  let at = 0;
  const steps = run.steps.map((step, index) => {
    const offsetMs = at;
    at += step.durationMs + 40;
    const tokens = (step.tokensIn ?? 0) + (step.tokensOut ?? 0);
    return {
      spanId: `${run.traceId.slice(0, 8)}-${index + 1}`,
      kind: step.kind,
      label: STEP_LABEL[step.kind],
      title: step.title,
      detail: step.kind === "model" ? `${tokens.toLocaleString("en-US")} tokens` : step.detail,
      offsetMs,
      durationMs: step.durationMs,
      failed: step.failed,
      ...(step.errorType ? { errorType: step.errorType } : {}),
    };
  });
  const inputTokens = run.steps.reduce((sum, step) => sum + (step.tokensIn ?? 0), 0);
  const outputTokens = run.steps.reduce((sum, step) => sum + (step.tokensOut ?? 0), 0);
  return {
    traceId: run.traceId,
    status: run.status === "failed" ? "failed" : "completed",
    startedAt: run.startedAt,
    title: run.title,
    ask: run.ask,
    answer: run.answer,
    ...(run.answer === null ? { answerMissing: { reason: "aborted" } } : {}),
    contentCaptured: true,
    runError: run.runError,
    totals: {
      durationMs: at - 40,
      spanCount: steps.length,
      inputTokens,
      outputTokens,
      tokens: inputTokens + outputTokens,
      costUsd: Math.round((inputTokens * 3e-6 + outputTokens * 15e-6) * 10_000) / 10_000,
      failedSpans: steps.filter((step) => step.failed).length,
    },
    steps,
    hiddenStepCount: 0,
  };
}

export const operations: McpOperation[] = [
  // A view's map shapes, as the real server reads them.
  ...mapShapesOperations(),
  ...showOperations(),
  defineOperation({
    id: "query_monitoring",
    domain: "observability",
    title: "Query monitoring data",
    description:
      'Run one query object over a time range: a metric (measures cost, error_rate, latency, trace_count, tokens; dimensions like agent), or {kind:\'sql\',text} RQL. Example: {"version":1,"kind":"metric","measures":[{"measure":"cost","aggregation":"sum"}]}.',
    scope: "project",
    mutates: false,
    params: loose,
    async execute(_ctx, params) {
      const p = params as Record<string, unknown>;
      // As the real one: the query object goes in `query`, and a query it cannot read is refused.
      if (!p.query || typeof p.query !== "object")
        throw new McpOperationError(
          "invalid_params",
          'query_monitoring takes {query: {...}}, e.g. {"query": {"version": 1, "kind": "sql", "text": "..."}}.',
        );
      const query = p.query as Record<string, unknown>;
      if (query.kind === "sql" && !String(query.text ?? "").trim())
        throw new McpOperationError("invalid_params", "A sql query needs its text.");
      const until = p.until ? new Date(String(p.until)) : new Date();
      const since = p.since ? new Date(String(p.since)) : new Date(until.getTime() - 7 * DAY);
      const result =
        query.kind === "sql"
          ? sqlAnswer(String(query.text ?? ""))
          : metricAnswer(query, since, until);
      const measure =
        (query.measures as { measure: string }[] | undefined)?.[0]?.measure ?? "RQL query";
      const first = (result as { series?: { total: number }[] }).series?.[0]?.total;
      const chart = typeof p.chart === "string" ? p.chart : "line";
      const widget = query.kind === "sql" ? null : consoleWidget(query, chart);
      const view = !widget
        ? undefined
        : {
            kind: "dashboard",
            projectId: PROJECT,
            name: "Query",
            href: `/project/${PROJECT}/explore`,
            range: { preset: "exact", from: since.toISOString(), to: until.toISOString() },
            filters: {},
            widgets: [
              {
                id: "query",
                name: measure.replace("_", " "),
                layout: { x: 0, y: 0, w: 12, h: 8 },
                widget,
                result,
              },
            ],
          };
      return {
        ...(view ? { view } : {}),
        data: {
          name: query.kind === "sql" ? "RQL query" : measure.replace("_", " "),
          summary:
            first !== undefined
              ? `${first} over the window.`
              : "3 rows of 3 columns: tool, failed_runs, error_rate.",
          result,
          href: `/project/${PROJECT}/explore`,
        },
        window: { since: since.toISOString(), until: until.toISOString() },
      };
    },
  }),
  defineOperation({
    id: "list_traces",
    domain: "observability",
    title: "List traces",
    description:
      "Recent runs of the project, newest first, with status. errorOnly: only failed runs. limit: at most this many (default 10).",
    scope: "project",
    mutates: false,
    params: loose,
    async execute(_ctx, params) {
      const p = params as { errorOnly?: unknown; limit?: unknown; agent?: unknown };
      const errorOnly = p.errorOnly === true || p.errorOnly === "true";
      const limit = Math.min(50, Math.max(1, Number(p.limit ?? 10) || 10));
      const matching = DEMO_RUNS.filter(
        (run) =>
          (!errorOnly || run.status === "failed") && (!p.agent || run.agent === String(p.agent)),
      );
      return {
        data: {
          total: matching.length,
          traces: matching.slice(0, limit).map((run) => ({
            traceId: run.traceId,
            title: run.title,
            agent: run.agent,
            status: run.status === "failed" ? "error" : "ok",
            ...(run.runError ? { error: run.runError } : {}),
            startedAt: run.startedAt,
            durationMs: runSummary(run).totals.durationMs,
          })),
        },
        truncated: matching.length > limit,
      };
    },
  }),
  defineOperation({
    id: "get_run_summary",
    domain: "observability",
    title: "Run as a conversation",
    description: "One run: status, title, steps with timing, the run's error, totals.",
    scope: "project",
    mutates: false,
    params: loose,
    async execute(_ctx, params) {
      const traceId = String((params as { traceId?: unknown }).traceId ?? "");
      const run = DEMO_RUNS.find((one) => one.traceId === traceId);
      if (!run) throw new McpOperationError("not_found", `No run ${traceId} in this project.`);
      return { data: runSummary(run) };
    },
  }),
  defineOperation({
    id: "get_agent_health",
    domain: "observability",
    title: "Get agent health",
    description: "Agent health over 7, 30 or 90 days: score and issues.",
    scope: "project",
    mutates: false,
    params: loose,
    async execute() {
      // The health fixture: a real reading, so the card draws as on the Agent health page.
      const result = healthFixtures["many-issues"]!.result as {
        structuredContent: { data: Record<string, unknown> };
        _meta: Record<string, unknown>;
      };
      return { data: result.structuredContent.data, view: result._meta[VIEW_META_KEY] as never };
    },
  }),
  defineOperation({
    id: "list_agent_cards",
    domain: "observability",
    title: "List the Needs you cards",
    description: "The project agent's cards for the caller, open proposals first.",
    scope: "project",
    mutates: false,
    params: loose,
    async execute() {
      return {
        data: {
          count: DEMO_CARDS.length,
          cards: DEMO_CARDS,
          settings: { showResolvedByOthers: true },
        },
        // FF_CARD_DECK=1 on the harness shows the cards in the deck look (`cardDeck`).
        view: { look: process.env.FF_CARD_DECK === "1" ? "deck" : "plain" },
      };
    },
  }),
  defineOperation({
    id: "resolve_agent_card",
    domain: "writes",
    title: "Act on a Needs you card",
    description:
      "Accept, reject, ack, skip or defer a card. The demo keeps the change in this process.",
    scope: "project",
    mutates: true,
    params: loose,
    async execute(_ctx, params) {
      const p = params as { cardId?: string; action?: string; defer?: { preset?: string } };
      const at = DEMO_CARDS.findIndex((card) => card.id === p.cardId);
      if (at < 0) throw new Error(`No card ${String(p.cardId)}.`);
      const card = DEMO_CARDS[at];
      const now = new Date().toISOString();
      const resolution = { by: "demo", name: "You", via: "mcp" as const, at: now };
      const next =
        p.action === "accept"
          ? { ...card, status: "resolved", outcome: "accepted", resolution, actions: [] }
          : p.action === "reject"
            ? { ...card, status: "resolved", outcome: "rejected", resolution, actions: [] }
            : p.action === "defer"
              ? {
                  ...card,
                  myState: {
                    status: "deferred",
                    deferredUntil: new Date(Date.now() + 3_600_000).toISOString(),
                  },
                  actions: [],
                }
              : {
                  ...card,
                  myState: {
                    status: p.action === "ack" ? "acknowledged" : "skipped",
                    deferredUntil: null,
                  },
                  actions: [],
                };
      DEMO_CARDS[at] = { ...next, updatedAt: now };
      return { data: DEMO_CARDS[at] };
    },
  }),
  defineOperation({
    id: "list_dashboards",
    domain: "observability",
    title: "List dashboards",
    description: "The project's dashboards.",
    scope: "project",
    mutates: false,
    params: loose,
    async execute() {
      return {
        data: {
          dashboards: [
            {
              id: "d77c1f0e-5a2b-4c3d-9e8f-0a1b2c3d4e5f",
              name: "Cost per agent",
              widgetCount: Object.keys(DASHBOARD_LAYOUTS).length,
            },
          ],
        },
      };
    },
  }),
  defineOperation({
    id: "get_dashboard",
    domain: "observability",
    title: "Get a dashboard",
    description: "One dashboard with its widgets and numbers.",
    scope: "project",
    mutates: false,
    params: loose,
    async execute() {
      const until = new Date();
      const since = new Date(until.getTime() - 30 * DAY);
      const per = metricAnswer(
        { measures: [{ measure: "cost" }], dimensions: ["agent"] },
        since,
        until,
      );
      const total = per.series.reduce((sum, s) => sum + s.total, 0);
      const one = (unit: string, value: number) => ({
        kind: "metric",
        unit,
        bucket: "day",
        buckets: ["x"],
        series: [{ groups: [], total: value, samples: 1, values: [value] }],
      });
      const widget = (title: string, chart: string, layout: object, result: unknown) => ({
        id: title,
        title,
        layout,
        widget: { title, chart, query: {} },
        result,
      });
      const widgets = Object.entries(DASHBOARD_LAYOUTS).map(([kind, layout]) => ({
        ...KINDS[kind],
        layout,
      }));
      return {
        data: {
          summary: `Cost per agent: ${widgets.length} widgets.\nCost: $${total.toFixed(2)}.\nRuns: 18,204.`,
          widgets: widgets.map(({ id, name, layout }) => ({ id, name, layout, summary: "" })),
        },
        view: {
          kind: "dashboard",
          projectId: PROJECT,
          name: "Cost per agent",
          href: `/project/${PROJECT}/dashboards/d77c1f0e`,
          range: {
            preset: "30d",
            from: since.toISOString().slice(0, 10),
            to: until.toISOString().slice(0, 10),
          },
          filters: {},
          widgets,
        },
      };
    },
  }),
];

let builtShow: ReturnType<typeof buildView> | undefined;

/**
 * The demo server; `stage` adds the pinned card. `cards` shares one store between servers, as the
 * HTTP entry does across its sessions; the view is built once per process.
 */
export async function createShowDemoServer({
  stage = false,
  cards,
}: {
  stage?: boolean;
  cards?: ShowCards;
} = {}) {
  builtShow ??= buildView("show");
  const built = await builtShow;
  const catalog = buildMcpAppCatalog(
    // The stage demo's view has its own address, so a host never mixes it up with ratel-show-demo's
    // ui://ratel/show. It carries a hash of the HTML: a host keeps a view it read once (Claude Code
    // read ui://ratel/show-stage once and never again), so a new build needs a new address.
    [
      {
        view: stage
          ? `show-stage-${createHash("sha256").update(built.html).digest("hex").slice(0, 8)}`
          : "show",
        title: "Ratel card",
        html: built.html,
        bindings: [{ tool: "show" }],
      },
    ],
    new Set(["whoami", "show", ...operations.map((op) => op.id)]),
  );
  return createRatelMcpServer({
    auth: { kind: "project-agent", projectId: PROJECT, organization: null } as never,
    registry: buildRegistry(operations),
    describeCaller: async () => ({ project: { id: PROJECT, name: "Site Copilot (demo)" } }),
    apps: catalog,
    clientRendersViews: true,
    consoleOrigin: "http://localhost:3000",
    ...(stage ? { cards: cards ?? memoryShowCards() } : {}),
  });
}
