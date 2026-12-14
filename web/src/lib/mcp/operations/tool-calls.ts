import { z } from "zod";
import {
  listToolCallStats,
  type ToolCallStat,
  type ToolCallStatsFilters,
} from "@/lib/ingest/runtime-events/tool-call-stats";
import { projectScoped } from "@/lib/mcp/operations/params";
import { listToolCallStatsCh, onTraceStore } from "@/lib/mcp/operations/trace-events-clickhouse";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { capRows, limitParam, TruncationTracker } from "@/lib/mcp/serialize";
import { resolveWindow, WINDOW_PRESETS, windowParams } from "@/lib/mcp/windows";
import { readTimeoutMs, withStatementTimeout } from "@/lib/platform/db/statement-timeout";

/**
 * Per-tool call figures from `trace_events` (RP-1805), from ClickHouse when the trace reads use it
 * (RTL-2268). Kept apart from `observability.ts`, whose
 * tool reads (`list_invoked_tools`, `get_cost_by_tool`) use `event_metrics` and so return nothing
 * for a project that sends only SDK events.
 */

export interface ToolCallOperationDeps {
  listToolCallStats: (projectId: string, filters: ToolCallStatsFilters) => Promise<ToolCallStat[]>;
  now: () => Date;
}

export const defaultToolCallDeps: ToolCallOperationDeps = {
  listToolCallStats: (projectId, filters) =>
    onTraceStore(
      () =>
        withStatementTimeout((db) => listToolCallStats(projectId, filters, db), {
          operation: "mcp_tool_call_stats",
          timeoutMs: readTimeoutMs(),
        }),
      (client) => listToolCallStatsCh(client, projectId, filters),
    ),
  now: () => new Date(),
};

export function toolCallOperations(
  deps: ToolCallOperationDeps = defaultToolCallDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "get_tool_call_stats",
      domain: "observability",
      title: "Tool call stats",
      description:
        "Per tool over a window: calls, errors, error rate and p50/p95 duration in ms, most-called first. Reads every finished tool call, from the SDK (sdkCalls) and from OTel tool spans (otlpCalls), so it also answers for a project that sends only SDK events, where list_invoked_tools has no rows. Default window: the last 7 days; at most 90. Run latency: get_trace_health.",
      keywords: [
        "tool call stats",
        "tool error rate and latency",
        "sdk tool calls",
        "tool errors",
        "tool latency",
        "slow tools",
        "failing tools",
        "sdk tools",
      ],
      scope: "project",
      mutates: false,
      params: z.object({
        ...projectScoped,
        ...windowParams,
        toolId: z.string().trim().min(1).max(200).optional().describe("Only this tool id."),
        limit: limitParam,
      }),
      async execute(ctx, params) {
        const window = resolveWindow(params, WINDOW_PRESETS.aggregates, deps.now());
        const rows = await deps.listToolCallStats(ctx.projectId, {
          since: window.since,
          until: window.until,
          toolId: params.toolId,
          limit: params.limit + 1,
        });
        const tracker = new TruncationTracker();
        const tools = tracker.take(capRows(rows, params.limit)).map((stat) => ({
          toolId: stat.toolId,
          calls: stat.calls,
          errors: stat.errors,
          errorRate: stat.calls === 0 ? 0 : Math.round((stat.errors / stat.calls) * 1000) / 1000,
          p50Ms: stat.p50Ms,
          p95Ms: stat.p95Ms,
          sdkCalls: stat.sdkCalls,
          otlpCalls: stat.otlpCalls,
        }));
        return {
          data: { source: "trace_events", tools },
          truncated: tracker.value,
          window: window.toJSON(),
          hint: window.clamped
            ? "The window was cut to 90 days. Ask for a shorter range to see older calls."
            : "list_sdk_events with view counts shows every SDK event type per subject.",
        };
      },
    }),
  ];
}
