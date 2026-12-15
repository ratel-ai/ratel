import {
  chCountRuntimeEventsByTypeAndSubject,
  chListToolCallStats,
} from "@/lib/ingest/runtime-events/clickhouse-reads";
import type { RuntimeEventsDb } from "@/lib/ingest/runtime-events/queries";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";

/**
 * Tool figures from `trace_events` (RP-1805). `list_invoked_tools` and `get_cost_by_tool` read
 * `event_metrics`, which only the OTLP paths write, so a project that sends only SDK events got
 * no tool rows. Every finished tool call is an `invoke_end` or `invoke_error` row here, from the
 * SDK (`ingest_source = 'runtime'`) or derived from an OTel tool span. Ingest drops an OTel tool
 * row that duplicates an SDK invoke (`otlp/runtime-duplicates.ts`), so the two never double-count.
 */

/** An exact window: `since` inclusive, `until` exclusive, on the event time. */
export interface ExactWindow {
  since: Date;
  until: Date;
}

export interface ToolCallStatsFilters extends ExactWindow {
  toolId?: string;
  limit?: number;
}

export interface ToolCallStat {
  toolId: string;
  calls: number;
  errors: number;
  /** Duration percentiles in whole ms over the calls that report one; null when none does. */
  p50Ms: number | null;
  p95Ms: number | null;
  /** Calls the SDK sent, and calls derived from OTel tool spans. */
  sdkCalls: number;
  otlpCalls: number;
}

export interface RuntimeEventCountFilters extends ExactWindow {
  type?: string;
  sourceId?: string;
  limit?: number;
}

export interface RuntimeEventCount {
  type: string;
  /** The tool, skill or server the event is about; null when it names none. Never a search query. */
  subject: string | null;
  count: number;
}

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

/** Per tool: calls, errors and the p50/p95 duration, most-called first. */
export async function listToolCallStats(
  projectId: string,
  filters: ToolCallStatsFilters,
  // Unused: the callers still pass their database handle.
  _db?: RuntimeEventsDb,
): Promise<ToolCallStat[]> {
  const client = await telemetryReadClient();
  return chListToolCallStats(client, projectId, filters, pageSize(filters.limit));
}

/** SDK events per type and subject over an exact window, the largest groups first. */
export async function countRuntimeEventsByTypeAndSubject(
  projectId: string,
  filters: RuntimeEventCountFilters,
  // Unused: the callers still pass their database handle.
  _db?: RuntimeEventsDb,
): Promise<RuntimeEventCount[]> {
  const client = await telemetryReadClient();
  return chCountRuntimeEventsByTypeAndSubject(client, projectId, filters, pageSize(filters.limit));
}

function pageSize(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit)));
}
