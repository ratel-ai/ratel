import type { CardSeverity } from "@/lib/agents/cards/domain";
import { traceWindowsCh } from "@/lib/agents/clickhouse-reads";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { AgentEventInput, EventSource } from "../types";
import { closedWindows, WINDOW_MS } from "../windows";

/**
 * Traces as events: one `traces.window` event per project and closed window with traces, never one
 * per trace. The payload has the trace count, the errors and the error rate, the p50 and p95
 * latency, and the cost. It reads the trace summaries (`traces` in ClickHouse), by the trace's
 * start; a window is read once it ended, so a summary that comes later than a few minutes is
 * not in it.
 */

export function tracesEventSource(): EventSource {
  return {
    name: "traces",
    async collect({ projects, since, now }) {
      const windows = closedWindows(since, now);
      if (projects.length === 0 || windows.length === 0) return [];
      const organizationOf = new Map(projects.map((p) => [p.projectId, p.organizationId]));
      const from = windows[0].start;
      const to = windows[windows.length - 1].end;
      const rows = await traceWindowsCh(
        await telemetryReadClient(),
        [...organizationOf.keys()],
        from,
        to,
        WINDOW_MS,
      );
      return rows.map((row): AgentEventInput => {
        const start = new Date(row.windowStart);
        const errorRate = row.traces > 0 ? row.errors / row.traces : 0;
        return {
          projectId: row.projectId,
          organizationId: organizationOf.get(row.projectId) ?? "",
          source: "traces",
          type: "traces.window",
          occurredAt: new Date(start.getTime() + WINDOW_MS),
          subjects: [],
          payload: {
            windowStart: start.toISOString(),
            windowMinutes: WINDOW_MS / 60_000,
            traces: row.traces,
            errors: row.errors,
            errorRate,
            p50Ms: row.p50,
            p95Ms: row.p95,
            costUsd: Math.round(row.costUsd * 1_000_000) / 1_000_000,
          },
          severity: errorRateSeverity(errorRate),
          dedupeKey: `traces:${start.toISOString()}`,
        };
      });
    },
  };
}

/** A hint from the error rate. */
function errorRateSeverity(errorRate: number): CardSeverity {
  if (errorRate >= 0.2) return "high";
  if (errorRate >= 0.05) return "medium";
  if (errorRate >= 0.02) return "low";
  return "info";
}
