import { OTLP_MODEL_CALL } from "@/lib/ingest/otlp/derive-model-calls";
import { ch, chRows, fromChDateTime } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";

/**
 * The tools an agent declared in its telemetry (AOBS-7): the names in
 * `gen_ai.tool.definitions` of its model calls. Ingest keeps them, names only,
 * as the `menu` of each `otlp_model_call` row (`otlp/derive-model-calls.ts`).
 * An agent that sends traces and does not sync a catalog through the SDK (a
 * coding agent) declares its tools only this way.
 */

export interface TelemetryDeclaredTool {
  name: string;
  /** The start of the latest model call that declared it. */
  lastDeclaredAt: Date;
  /** Model calls in the window that declared it. */
  modelCalls: number;
}

export type TelemetryDeclaredToolsDb = Pick<ReturnType<typeof getDb>, "execute">;

/** How far back a declaration counts: the retention of raw telemetry. */
const WINDOW_DAYS = 30;
export const TELEMETRY_DECLARED_TOOLS_LIMIT = 1_000;

/** The declared tool names of the last 30 days, by name. At most 1,000. */
export async function listTelemetryDeclaredTools(
  projectId: string,
  options: { now?: Date } = {},
  // Unused: the callers still pass their database handle.
  _db?: TelemetryDeclaredToolsDb,
): Promise<TelemetryDeclaredTool[]> {
  const since = new Date((options.now ?? new Date()).getTime() - WINDOW_DAYS * 86_400_000);
  const rows = await chRows<{ name: string; last: string; calls: number }>(
    await telemetryReadClient(),
    ch`SELECT arrayJoin(JSONExtract(payload, 'menu', 'Array(String)')) AS name,
        toString(max(occurred_at)) AS last, count() AS calls
      FROM trace_events FINAL
      WHERE project_id = ${projectId} AND type = ${OTLP_MODEL_CALL}
        AND occurred_at >= ${since} AND JSONType(payload, 'menu') = 'Array'
      GROUP BY name ORDER BY name ASC LIMIT ${TELEMETRY_DECLARED_TOOLS_LIMIT}`,
  );
  return rows.map((row) => ({
    name: row.name,
    lastDeclaredAt: fromChDateTime(row.last),
    modelCalls: Number(row.calls),
  }));
}
