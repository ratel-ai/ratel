import { ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import type { RuntimeInvoke, RuntimeInvokeProbe } from "./runtime-duplicates";

/** Rows one probe reads at most: an export batch holds at most a few thousand tool spans. */
export const MAX_RUNTIME_INVOKES = 20_000;

const RUNTIME_INVOKE_TYPES = [
  "invoke_start",
  "invoke_end",
  "invoke_error",
  "gateway_invoke",
  "gateway_error",
];

/**
 * The project's SDK (runtime lane) invokes of the probed tools in the probed
 * sessions, between `from` and `to`. One bounded read of ClickHouse per export
 * batch, over the batch's time span. Older SDK rows carry no ingest source;
 * anything not from OTLP is the SDK's.
 */
export async function findRuntimeInvokes(
  projectId: string,
  probe: RuntimeInvokeProbe,
  // Unused: the callers still pass their database handle.
  _db?: Pick<ReturnType<typeof getDb>, "select">,
): Promise<RuntimeInvoke[]> {
  if (probe.sessionIds.length === 0 || probe.toolIds.length === 0) return [];
  const rows = await chRows<{ sessionId: string | null; toolId: string | null; atMs: number }>(
    await telemetryReadClient(),
    ch`SELECT session_id AS sessionId, tool_id AS toolId,
        toUnixTimestamp64Micro(event_time) / 1000 AS atMs
      FROM trace_events FINAL
      WHERE project_id = ${projectId} AND type IN ${RUNTIME_INVOKE_TYPES}
        AND event_time >= ${probe.from} AND event_time <= ${probe.to}
        AND (ingest_source IS NULL OR ingest_source != 'otlp')
        AND session_id IN ${[...probe.sessionIds]} AND tool_id IN ${[...probe.toolIds]}
      LIMIT ${raw(String(MAX_RUNTIME_INVOKES))}`,
  );
  return rows.flatMap((row) =>
    row.sessionId && row.toolId
      ? [{ sessionId: row.sessionId, toolId: row.toolId, at: new Date(Number(row.atMs)) }]
      : [],
  );
}
