import { z } from "zod";
import type { ToolsByName } from "@/lib/ingest/categorize";
import { addCostSplits, type CostSplit, getDailyCostSplit } from "@/lib/ingest/cost-split";
import { isGatewayTool } from "@/lib/ingest/gateway-tools";
import {
  type DailyAggregateRow,
  getDailyAggregates,
  getToolMetrics,
} from "@/lib/ingest/otlp/queries";
import { notFound } from "@/lib/mcp/errors";
import {
  type ContentAccessDeps,
  contentHint,
  mayReadContent,
  readContentOptIn,
  withheldMarker,
  withheldStep,
} from "@/lib/mcp/operations/content-access";
import { projectScoped } from "@/lib/mcp/operations/params";
import {
  contentFreeTitle,
  cursorParam,
  encodePageCursor,
  recordSortParams,
  requireCursor,
  resolvePagedWindow,
  resolveRunListQuery,
  runFilterParams,
  spanFacetParams,
  spanFacts,
  traceFilters,
  traceIdParam,
} from "@/lib/mcp/operations/runs";
import { consoleUrl } from "@/lib/mcp/public-origin";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { capRows, limitParam, round, TruncationTracker } from "@/lib/mcp/serialize";
import { resolveWindow, WINDOW_PRESETS, windowParams } from "@/lib/mcp/windows";
import { getLogger } from "@/lib/platform/logger";
import { projectProfileFor } from "@/lib/readings/trace-signals/profile-store";
import type { ReadProfile } from "@/lib/readings/trace-signals/project-profile";
import {
  readUnifiedRunStatus,
  type UnifiedRunStatusRead,
  unifiedRunStatusFor,
} from "@/lib/readings/trace-signals/run-status-gate";
import { buildToolUsage } from "@/lib/synthesis/dashboard";
import { AGENT_DIMENSIONS } from "@/lib/synthesis/traces/agent-dimensions";
import {
  countToolCalls,
  getSpanAggregates,
  getTraceDailyAggregates,
  getTraceFacets,
  getTraceKpis,
  getTraceSpansWithTruncation,
  getTracesIngestDiagnostics,
  listOperations as listTraceOperations,
  listTraces,
  type TraceFacets,
} from "@/lib/synthesis/traces/queries";
import { listRunAsks, listRunTools } from "@/lib/synthesis/traces/run-details";
import { runStatus, unifiedRunStatus } from "@/lib/synthesis/traces/v2/runs";
import { parseTraceCursor, serializeTraceCursor } from "@/lib/synthesis/traces/view";
import { askCopy } from "@/lib/views/project-profile/copy";
import { loadTraceViewProps } from "@/lib/views/traces/trace-view-props";
import type { TraceViewProps } from "@/lib/views/traces/trace-view-types";
import { withoutCapturedText } from "@/lib/views/traces/without-captured-text";

/**
 * Observability reads.
 *
 * Two sources live in this file and they are not interchangeable, which is the
 * thing most likely to produce a confidently wrong answer here.
 *
 *  - **Spans** (`lib/traces/queries.ts`) carry
 *    per-request detail: latency percentiles, error status, individual traces.
 *  - **Derived event metrics** (`getDailyAggregates`, `getToolMetrics`) carry
 *    token and cost accounting. They are always on, and they are what the
 *    project home page and dashboard render.
 *
 * Both report tokens and cost, computed from different pipelines, so they can
 * disagree. When they do, the event metrics are the number the customer already
 * sees on their own screen, which makes them the one to quote. Every response
 * below therefore names its own `source`, and every description says which
 * questions belong to it and which tool to prefer otherwise. An agent choosing
 * between five overlapping tools by name alone will otherwise pick by vibe.
 *
 * `get_cost_by_tool` reads both: its tokens are event metrics, and its `calls`
 * are tool spans, because only a span records each tool call that ran. It
 * names the second source in `callsSource` (see `toolCostRows`).
 *
 * Everything here is summarized on the way out. A trace's raw spans carry full
 * prompt and response payloads: returning them verbatim would hand an agent
 * tens of thousands of tokens to answer a question about latency, which is the
 * exact waste this product measures. Spans are therefore projected down to
 * name, timing, status, tokens and the few facts the step inspector shows, and
 * `get_trace` caps the count on top of the query's own limit. The payloads are
 * one call further away, previewed, in `runs.ts` (`get_span`,
 * `get_trace_conversation`). A run's ask and a search's words are captured
 * text, returned only to a caller that may read it (`mayReadContent`).
 */
const SPAN_CAP = 200;

/** The Runs list keeps this much of an ask; get_run_summary has a longer preview. */
const RUN_ASK_CHARS = 240;
const RUN_TOOL_CAP = 15;
/** Facet values per dimension; the query itself allows up to 50. */
const FACET_VALUE_CAP = 20;

/**
 * Which pipeline produced the numbers in a response.
 *
 * Carried in the data rather than only in the descriptions because that is
 * where it survives: an agent summarising two results into one answer has the
 * prose long behind it, and two token totals that disagree are indistinguishable
 * once they are bare numbers in a context window.
 */
const SPAN_SOURCE = "spans" as const;
const METRICS_SOURCE = "event_metrics" as const;

export interface ObservabilityOperationDeps extends ContentAccessDeps {
  listTraces: typeof listTraces;
  getTraceKpis: typeof getTraceKpis;
  getTraceDailyAggregates: typeof getTraceDailyAggregates;
  getTraceFacets: typeof getTraceFacets;
  getSpanAggregates: typeof getSpanAggregates;
  getTraceSpansWithTruncation: typeof getTraceSpansWithTruncation;
  listTraceOperations: typeof listTraceOperations;
  getTracesIngestDiagnostics: typeof getTracesIngestDiagnostics;
  getDailyAggregates: typeof getDailyAggregates;
  getDailyCostSplit: typeof getDailyCostSplit;
  getToolMetrics: typeof getToolMetrics;
  countToolCalls: typeof countToolCalls;
  listRunTools: typeof listRunTools;
  listRunAsks: typeof listRunAsks;
  /** The `unifiedRunStatus` switch for the project; absent reads as off. */
  unifiedRunStatus?: UnifiedRunStatusRead;
  /**
   * The console trace page's TraceView props (lib/traces/v2/trace-view-props.ts),
   * for get_trace's view; null when the read fails (the call answers without them).
   */
  loadTraceViewProps: (
    projectId: string,
    traceId: string,
    profile?: ReadProfile | null,
  ) => Promise<TraceViewProps | null>;
  /** An absolute console link for a path (`public-origin.ts`); the default is this deployment's. */
  consoleUrl?: (path: string) => string | null;
  /**
   * What content the traces hold (ADR-0020), as the console reads it: null when
   * unreadable. Optional, so a stub without it reads none.
   */
  projectProfile?: (
    projectId: string,
    organizationId: string | null,
  ) => Promise<ReadProfile | null>;
}

/** The profile's one line for a tool's hint, or null without one. */
function profileHint(profile: ReadProfile | null): string | null {
  // Behind `runSteps` (ADR-0020): only what the step types say.
  return profile ? (askCopy(profile)?.detail ?? null) : null;
}

/** get_trace's hint, by whether content may be read. */
function getTraceHint(content: boolean): string | undefined {
  return content
    ? "get_span opens one span with its attributes and tool payloads; get_run_summary tells the run as a conversation; get_trace_conversation shows its messages; get_trace_ranking lists its experiment records."
    : contentHint(
        false,
        "Search queries are left out here. get_span opens one span's timing, model, tokens, status and error type, without its attributes or tool payloads; get_run_summary lists the run's steps; get_trace_ranking lists its experiment records.",
      );
}

function withProfileHint(
  profile: ReadProfile | null,
  hint: string | undefined,
): string | undefined {
  const line = profileHint(profile);
  if (!line) return hint;
  return hint ? `${line} ${hint}` : line;
}

const logger = getLogger("mcp/observability");

async function readTraceViewProps(
  projectId: string,
  traceId: string,
  profile?: ReadProfile | null,
): Promise<TraceViewProps | null> {
  const tracesPath = `/project/${encodeURIComponent(projectId)}/traces`;
  try {
    return await loadTraceViewProps(projectId, traceId, {
      profile: profile ?? null,
      listHref: tracesPath,
      compareHref: `${tracesPath}?compare=${encodeURIComponent(traceId)}`,
      tab: undefined,
      spanId: null,
    });
  } catch (err) {
    logger.error(
      { err, project_id: projectId },
      "trace view props failed; the view gets the trace without them",
    );
    return null;
  }
}

export const defaultObservabilityDeps: ObservabilityOperationDeps = {
  listTraces,
  getTraceKpis,
  getTraceDailyAggregates,
  getTraceFacets,
  getSpanAggregates,
  getTraceSpansWithTruncation,
  listTraceOperations,
  getTracesIngestDiagnostics,
  getDailyAggregates,
  getDailyCostSplit,
  getToolMetrics,
  countToolCalls,
  listRunTools,
  listRunAsks,
  unifiedRunStatus: readUnifiedRunStatus,
  loadTraceViewProps: readTraceViewProps,
  projectProfile: (projectId, organizationId) => projectProfileFor(projectId, organizationId),
  contentOptIn: readContentOptIn,
};

export function observabilityOperations(
  deps: ObservabilityOperationDeps = defaultObservabilityDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "get_trace_health",
      domain: "observability",
      title: "Latency and error rate",
      description:
        "Headline health over a window, from spans: trace count, error rate (a trace failed when its root span reports an error), p50 and p95 latency, plus token and cost totals. The cheapest answer to how a project is performing. For spend questions prefer get_cost_by_day, which reads the metrics the customer sees on their own dashboard and works even when trace surfaces are off.",
      keywords: ["latency", "p95", "slow", "error rate", "performance", "how fast"],
      scope: "project",
      mutates: false,
      params: z.object({
        ...projectScoped,
        ...windowParams,
        includeDaily: z
          .boolean()
          .default(false)
          .describe("Also return a per-day series over the window."),
      }),
      async execute(ctx, params) {
        const window = resolveWindow(params, WINDOW_PRESETS.aggregates);
        const [kpis, daily] = await Promise.all([
          deps.getTraceKpis(ctx.projectId, { since: window.since, until: window.until }),
          params.includeDaily
            ? deps.getTraceDailyAggregates(ctx.projectId, {
                since: window.since,
                until: window.until,
              })
            : Promise.resolve(undefined),
        ]);
        return {
          data: {
            source: SPAN_SOURCE,
            kpis: {
              ...kpis,
              errorRate: round(kpis.errorRate),
              averageLatencyMs: round(kpis.averageLatencyMs, 1),
              p50LatencyMs: round(kpis.p50LatencyMs, 1),
              p95LatencyMs: round(kpis.p95LatencyMs, 1),
            },
            ...(daily ? { daily } : {}),
          },
          window: window.toJSON(),
          ...(window.clamped
            ? { hint: "The requested window exceeded the maximum and was clamped." }
            : {}),
        };
      },
    }),
    defineOperation({
      id: "list_traces",
      domain: "observability",
      title: "List traces",
      description:
        "Runs (traces) as the Runs page lists them: duration, status, spans, tokens, cost, variant. Filter by name, model, tool, experiment, variant, status, service, environment or duration, token and cost ranges; sort and page with cursor. includeDetails adds each run's ask and tools. get_run_summary opens one; get_run_stats totals the same filters.",
      keywords: [
        "traces",
        "requests",
        "runs",
        "recent",
        "browse requests",
        "slowest runs",
        "failed runs",
      ],
      scope: "project",
      mutates: false,
      params: z.object({
        ...projectScoped,
        ...windowParams,
        ...traceFilters,
        ...runFilterParams,
        ...spanFacetParams,
        ...recordSortParams,
        cursor: cursorParam,
        limit: limitParam,
        includeFacets: z
          .boolean()
          .default(false)
          .describe(
            "Also return the available filter values for this window, each with a count: the runs that have it with the unifiedRunStatus switch on, else the spans.",
          ),
        includeDetails: z
          .boolean()
          .default(false)
          .describe(
            "Also return each run's ask (when content is captured), tools called, and status.",
          ),
      }),
      async execute(ctx, params) {
        const { window, token } = resolvePagedWindow(params, WINDOW_PRESETS.traces);
        const query = resolveRunListQuery(ctx.projectId, params, window);
        const cursor = requireCursor(token, (raw) => parseTraceCursor(raw, query.filters));
        // RP-1797/RP-1798: with the switch, filters match on the run and facets count runs.
        const unified = await unifiedRunStatusFor(ctx, deps);
        const rule = unified ? { unifiedRunStatus: true } : {};
        const [page, facets, profile] = await Promise.all([
          deps.listTraces(ctx.projectId, {
            ...query.queryOptions,
            ...rule,
            ...(cursor ? { cursor } : {}),
            limit: params.limit,
          }),
          params.includeFacets
            ? deps.getTraceFacets(ctx.projectId, { ...query.facetOptions, ...rule })
            : Promise.resolve(undefined),
          deps.projectProfile?.(ctx.projectId, ctx.organizationId) ?? Promise.resolve(null),
        ]);

        // The Runs page's two extra columns, read for this page's runs only.
        const traceIds = page.items.map((trace) => trace.traceId);
        const details = params.includeDetails && traceIds.length > 0;
        const content = details ? await mayReadContent(ctx, deps) : true;
        const [tools, asks] = details
          ? await Promise.all([
              deps.listRunTools(ctx.projectId, traceIds),
              deps.listRunAsks(ctx.projectId, traceIds),
            ])
          : [undefined, undefined];

        const tracker = new TruncationTracker();
        tracker.mark(page.hasMore);
        const runDetails = (trace: (typeof page.items)[number]) => {
          if (!params.includeDetails) return {};
          const ask = asks?.get(trace.traceId);
          const hasRoot = ask?.hasRoot ?? true;
          return {
            status: unified
              ? unifiedRunStatus(trace, hasRoot)
              : runStatus(trace.statusCode, trace.errorCount, hasRoot),
            ask: content && ask?.prompt ? tracker.text(ask.prompt, RUN_ASK_CHARS) : null,
            tools: tracker.take(capRows(tools?.get(trace.traceId) ?? [], RUN_TOOL_CAP)),
          };
        };

        return {
          data: {
            count: page.items.length,
            hasMore: page.hasMore,
            nextCursor:
              page.hasMore && page.nextCursor
                ? encodePageCursor(window, serializeTraceCursor(page.nextCursor, query.filters))
                : null,
            traces: page.items.map((trace) => ({
              traceId: trace.traceId,
              rootName: trace.rootName,
              serviceName: trace.serviceName,
              startedAt: trace.startedAt.toISOString(),
              durationMs: round(trace.durationMs, 1),
              statusCode: trace.statusCode,
              spanCount: trace.spanCount,
              errorCount: trace.errorCount,
              totalTokens: trace.totalTokens,
              costUsd: round(trace.costUsd, 6),
              experimentName: trace.experimentName,
              experimentArm: trace.experimentArm,
              ...runDetails(trace),
            })),
            ...(facets ? { facets: capFacets(facets, tracker) } : {}),
            ...withheldMarker(content),
            // Withheld text is a person's step: say it and link Settings, as evals_preview_dataset does.
            ...withheldStep(content, ctx.projectId, deps.consoleUrl ?? consoleUrl),
            // ADR-0020: what content the traces hold; null when unreadable.
            ...(profile ? { profile } : {}),
          },
          truncated: tracker.value,
          window: window.toJSON(),
          hint: withProfileHint(
            profile,
            contentHint(
              content,
              page.hasMore
                ? "Pass nextCursor as cursor, with the same filters, for the next page. get_run_summary opens one run."
                : "get_run_summary tells one run as a conversation; get_trace lists its spans. list_span_groups aggregates across runs.",
              { projectId: ctx.projectId, link: deps.consoleUrl ?? consoleUrl },
            ),
          ),
        };
      },
    }),
    defineOperation({
      id: "get_trace",
      domain: "observability",
      title: "Get trace",
      description:
        "The span breakdown for one trace: each span's name, kind, status, duration, tokens, and where they apply its step kind, model, tool, cost, error type and search. Payload bodies are not returned: get_span opens one span in full, get_trace_conversation shows the messages.",
      keywords: ["trace", "one trace", "span tree", "waterfall", "single request", "timeline"],
      scope: "project",
      mutates: false,
      params: z.object({
        ...projectScoped,
        traceId: traceIdParam,
        limit: z.number().int().min(1).max(SPAN_CAP).default(SPAN_CAP),
      }),
      async execute(ctx, params) {
        // Ingest stores ids lowercase; the console lowercases a pasted id too.
        const traceId = params.traceId.trim().toLowerCase();
        const load = await deps.getTraceSpansWithTruncation(ctx.projectId, traceId);
        if (load.spans.length === 0) throw notFound("trace");
        const content = await mayReadContent(ctx, deps);
        const profile = (await deps.projectProfile?.(ctx.projectId, ctx.organizationId)) ?? null;

        const tracker = new TruncationTracker();
        tracker.mark(load.truncated);
        const spans = tracker.take(capRows(load.spans, params.limit));
        // The view renders the console's TraceView from the trace page's own props, text withheld as here.
        const props = ctx.forView
          ? await deps.loadTraceViewProps(ctx.projectId, traceId, profile)
          : null;
        const root = load.spans.find((span) => span.parentSpanId === null) ?? load.spans[0]!;

        return {
          ...(props
            ? {
                view: {
                  kind: "trace",
                  props: content ? props : withoutCapturedText(props, contentFreeTitle(root)),
                },
              }
            : {}),
          data: {
            traceId,
            spanCount: load.spans.length,
            spans: spans.map((span) => ({
              spanId: span.spanId,
              parentSpanId: span.parentSpanId,
              name: span.name,
              kind: span.kind,
              statusCode: span.statusCode,
              startedAt: span.startedAt?.toISOString() ?? null,
              durationMs: round(span.durationMs, 1),
              serviceName: span.serviceName,
              inputTokens: span.inputTokens,
              outputTokens: span.outputTokens,
              ...spanFacts(span, tracker, content),
            })),
            ...withheldMarker(content),
            // ADR-0020: what content the traces hold; null when unreadable.
            ...(profile ? { profile } : {}),
          },
          truncated: tracker.value,
          hint: withProfileHint(profile, getTraceHint(content)),
        };
      },
    }),
    defineOperation({
      id: "list_span_groups",
      domain: "observability",
      title: "Spans grouped by model, tool or operation",
      description:
        "Span statistics grouped by operation name, model or tool: call counts, error counts, latency and token usage. The only grouped view carrying latency, which leaves out the time a step waited for a person. Also by MCP server, command, skill, agent, chat, task or repo; tool counts each Bash:<command> as Bash. For per-tool token and cost totals that match the dashboard, prefer get_cost_by_tool.",
      keywords: [
        "group by model",
        "which model dominates",
        "by tool",
        "by operation",
        "grouped",
        "mcp server",
        "command",
        "skill",
        "sub-agent",
        "cost by repo",
        "cost by task",
        "cost by chat",
      ],
      scope: "project",
      mutates: false,
      params: z.object({
        ...projectScoped,
        ...windowParams,
        ...traceFilters,
        groupBy: z.enum(["name", "model", "tool", ...AGENT_DIMENSIONS]).default("name"),
        limit: limitParam,
      }),
      async execute(ctx, params) {
        const window = resolveWindow(params, WINDOW_PRESETS.aggregates);
        const tracker = new TruncationTracker();
        const rows = await deps.listTraceOperations(ctx.projectId, {
          since: window.since,
          until: window.until,
          groupBy: params.groupBy,
          model: params.model,
          tool: params.tool,
          errorOnly: params.errorOnly,
          experiment: params.experiment,
        });
        const page = tracker.take(capRows(rows, params.limit));
        return {
          data: {
            source: SPAN_SOURCE,
            groupBy: params.groupBy,
            count: page.length,
            total: rows.length,
            operations: page,
          },
          truncated: tracker.value,
          window: window.toJSON(),
        };
      },
    }),
    defineOperation({
      id: "get_span_totals",
      domain: "observability",
      title: "Span totals for a filtered slice",
      description:
        "One row of span totals for a filtered slice: span count, error count, token totals and cost. Use it to size a specific slice (one model, one tool, errors only) rather than to browse. Same source as get_trace_health, so prefer that one for latency percentiles, or get_cost_by_day for spend.",
      keywords: ["totals for a filter", "spans", "sum", "how many spans", "slice"],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped, ...windowParams, ...traceFilters }),
      async execute(ctx, params) {
        const window = resolveWindow(params, WINDOW_PRESETS.aggregates);
        const summary = await deps.getSpanAggregates(ctx.projectId, {
          since: window.since,
          until: window.until,
          model: params.model,
          tool: params.tool,
          errorOnly: params.errorOnly,
          experiment: params.experiment,
        });
        return { data: { source: SPAN_SOURCE, summary }, window: window.toJSON() };
      },
    }),
    defineOperation({
      id: "get_cost_by_day",
      domain: "observability",
      title: "Cost and tokens per day",
      description:
        "Tokens and cost per day: the series of the home page and dashboards, so quote it for spend. For latency or single requests, use the span tools. runs counts distinct runs; modelCalls counts model calls. isLowerBound: unpricedCalls or tokenlessCalls above 0. costSplit: cacheReadCost, cacheWriteCost, uncachedInputCost, outputCost, unsplitCost; a null cache cost was not reported.",
      keywords: ["cost", "spend", "budget", "tokens", "per day", "over time", "how much"],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped, ...windowParams }),
      async execute(ctx, params) {
        const window = resolveWindow(params, WINDOW_PRESETS.aggregates);
        // RP-1793..1795: distinct runs, lower-bound marks, cost split.
        const [aggregates, splits] = await Promise.all([
          deps.getDailyAggregates(ctx.projectId, window.since, window.until, undefined, {
            accurate: true,
          }),
          deps.getDailyCostSplit(ctx.projectId, window.since, window.until),
        ]);
        // RP-1795: what each day's cost paid for.
        const rows = aggregates.map((row) => ({
          ...row,
          costSplit: roundedSplit(splits.get(row.day) ?? NO_COST_SPLIT),
        }));
        const totals = {
          ...costTotals(aggregates),
          costSplit: roundedSplit([...splits.values()].reduce(addCostSplits, NO_COST_SPLIT)),
        };
        const hints = [
          window.clamped
            ? "The requested window exceeded the 90-day maximum and was clamped."
            : null,
          totals.isLowerBound
            ? `The total is a lower bound: ${totals.unpricedCalls} model calls have no price and ${totals.tokenlessCalls} reported no tokens. A project model price prices the unpriced ones; a call with no tokens cannot be priced.`
            : null,
        ].filter((hint): hint is string => hint !== null);
        return {
          data: {
            source: METRICS_SOURCE,
            days: rows.length,
            series: rows,
            totals,
          },
          window: window.toJSON(),
          ...(hints.length > 0 ? { hint: hints.join(" ") } : {}),
        };
      },
    }),
    defineOperation({
      id: "get_cost_by_tool",
      domain: "observability",
      title: "Cost and tokens per tool",
      description:
        "Tool-definition tokens and calls per tool, largest first. tokens is the definition size in the prompts, not the tokens of its calls. calls counts the tool calls that ran. promptCalls counts the tool calls that the stored prompts show. usedTokens/unusedTokens: in prompts that did or did not call it (also definitionTokens, usedDefinitionTokens, unusedDefinitionTokens). Errors: list_span_groups.",
      keywords: [
        "cost per tool",
        "which tool costs most",
        "per tool",
        "overhead",
        "gateway meta-tools",
        "tool calls",
      ],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped, ...windowParams, limit: limitParam }),
      async execute(ctx, params) {
        const window = resolveWindow(params, WINDOW_PRESETS.aggregates);
        const tracker = new TruncationTracker();
        const [perEvent, executedCalls] = await Promise.all([
          deps.getToolMetrics(ctx.projectId, window.since, window.until),
          deps.countToolCalls(ctx.projectId, window.since, window.until),
        ]);
        const rows = toolCostRows(perEvent ?? [], executedCalls);
        // RP-1796: the token fields under names that say what they count.
        const tools = rows.map((row) => ({
          ...row,
          definitionTokens: row.tokens,
          usedDefinitionTokens: row.usedTokens,
          unusedDefinitionTokens: row.unusedTokens,
        }));
        const page = tracker.take(capRows(tools, params.limit));
        return {
          data: {
            source: METRICS_SOURCE,
            callsSource: SPAN_SOURCE,
            count: page.length,
            total: tools.length,
            tools: page,
          },
          truncated: tracker.value,
          window: window.toJSON(),
        };
      },
    }),
    defineOperation({
      id: "get_traces_ingest_diagnostics",
      domain: "observability",
      title: "Trace ingest diagnostics",
      description:
        "Whether this project has received any agent events or OTel spans, and when the latest of each arrived. Answers whether a project that looks empty has received data at all. For why SDK events were refused or dropped, call list_sdk_events with view rejects or drops.",
      keywords: ["traces not arriving", "ingest", "dropped spans", "no telemetry"],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        const diagnostics = await deps.getTracesIngestDiagnostics(ctx.projectId);
        return { data: { diagnostics } };
      },
    }),
  ];
}

/** The split of a day with no priced call: nothing reported, nothing to place. */
const NO_COST_SPLIT: CostSplit = {
  cacheReadCost: null,
  cacheWriteCost: null,
  uncachedInputCost: 0,
  outputCost: 0,
  unsplitCost: 0,
};

/** A split at the stored cost precision (6 places); a null cache figure stays null. */
function roundedSplit(split: CostSplit): CostSplit {
  const at6 = (usd: number) => round(usd, 6) ?? 0;
  return {
    cacheReadCost: split.cacheReadCost === null ? null : at6(split.cacheReadCost),
    cacheWriteCost: split.cacheWriteCost === null ? null : at6(split.cacheWriteCost),
    uncachedInputCost: at6(split.uncachedInputCost),
    outputCost: at6(split.outputCost),
    unsplitCost: at6(split.unsplitCost),
  };
}

/**
 * get_cost_by_day's window totals. No run total: a run
 * that crosses midnight counts on each of its days.
 */
function costTotals(rows: DailyAggregateRow[]) {
  const sum = (pick: (row: DailyAggregateRow) => number | undefined) =>
    rows.reduce((total, row) => total + (pick(row) ?? 0), 0);
  const unpricedCalls = sum((row) => row.unpricedCalls);
  const tokenlessCalls = sum((row) => row.tokenlessCalls);
  return {
    costUsd:
      round(
        sum((row) => row.costUsd),
        6,
      ) ?? 0,
    modelCalls: sum((row) => row.modelCalls),
    unpricedCalls,
    tokenlessCalls,
    isLowerBound: unpricedCalls > 0 || tokenlessCalls > 0,
  };
}

/** Facet values capped per dimension, most frequent first as the query ranks them. */
function capFacets(facets: TraceFacets, tracker: TruncationTracker): TraceFacets {
  return Object.fromEntries(
    Object.entries(facets).map(([key, values]) => [
      key,
      tracker.take(capRows(values, FACET_VALUE_CAP)),
    ]),
  ) as TraceFacets;
}

/**
 * One row per tool for get_cost_by_tool, largest token footprint first.
 *
 * `calls` is the count of tool spans: the calls that ran. `promptCalls` is the
 * count in `event_metrics.tools_by_name`: the calls that ingest found in the
 * stored prompt of each model call. Ingest reads one export batch at a time, so
 * it does not see a tool span that arrived before its model call (RP-1115), and
 * `promptCalls` can be lower than `calls`. The used and unused tokens follow
 * `promptCalls`, because both come from the same row. A tool that ran, but that
 * no stored prompt shows, has a row with zero tokens.
 */
function toolCostRows(perEvent: ToolsByName[], executedCalls: ReadonlyMap<string, number>) {
  // One map per model call: merged into one row per tool, as the dashboard does.
  const { tools } = buildToolUsage(perEvent, 0);
  const inMetrics = new Set(tools.map((tool) => tool.name));
  const spansOnly = [...executedCalls.keys()]
    .filter((name) => !inMetrics.has(name))
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, calls: 0, usedTokens: 0, unusedTokens: 0 }));
  return [...tools, ...spansOnly].map((tool) => ({
    name: tool.name,
    isGatewayMetaTool: isGatewayTool(tool.name),
    calls: executedCalls.get(tool.name) ?? 0,
    promptCalls: tool.calls,
    tokens: tool.usedTokens + tool.unusedTokens,
    usedTokens: tool.usedTokens,
    unusedTokens: tool.unusedTokens,
  }));
}
