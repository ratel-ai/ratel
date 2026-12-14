import { and, eq } from "drizzle-orm";
import { OTLP_MODEL_CALL } from "@/lib/ingest/otlp/derive-model-calls";
import { traceEvents } from "@/lib/ingest/trace-events/schema";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import {
  getTracesIngestDiagnostics,
  type TracesIngestDiagnostics,
} from "@/lib/synthesis/traces/queries";
import { latestSdkEventAt } from "@/lib/views/home/overview-reads";

/**
 * Whether a project has its first data yet, and whether its spans carry model calls. The setup
 * guide polls the first half to replace itself with the Overview without a reload; the Overview
 * reads the second to say why spans that arrived give no cost, tokens or intents.
 */
export interface FirstData {
  /** Anything arrived: OTLP events or spans, or an SDK event. What Overview's `hasTelemetry` keys on. */
  arrived: boolean;
  hasSpans: boolean;
  /** At least one span was read as a model call (it had the gen_ai.* attributes for it). */
  hasModelCalls: boolean;
}

export function firstDataFrom(input: {
  diagnostics: Pick<TracesIngestDiagnostics, "hasEvents" | "hasSpans">;
  sdkLatestAt: Date | null;
  hasModelCalls: boolean;
}): FirstData {
  const { diagnostics } = input;
  return {
    arrived: diagnostics.hasEvents || diagnostics.hasSpans || input.sdkLatestAt !== null,
    hasSpans: diagnostics.hasSpans,
    hasModelCalls: input.hasModelCalls,
  };
}

/** Spans came in, and not one of them was a model call: the Overview's notice. */
export function spansWithoutModelCalls(data: FirstData): boolean {
  return data.hasSpans && !data.hasModelCalls;
}

/** One index lookup: any model call the project's spans gave. */
export async function hasModelCall(
  projectId: string,
  db: Pick<ReturnType<typeof getDb>, "select"> = getDb(),
): Promise<boolean> {
  const client = await telemetryReadClient();
  if (client) {
    const rows = await chRows<{ one: number }>(
      client,
      ch`SELECT 1 AS one FROM trace_events FINAL
        WHERE project_id = ${projectId} AND type = ${OTLP_MODEL_CALL} LIMIT 1`,
    );
    return rows.length > 0;
  }
  const rows = await db
    .select({ id: traceEvents.id })
    .from(traceEvents)
    .where(and(eq(traceEvents.projectId, projectId), eq(traceEvents.type, OTLP_MODEL_CALL)))
    .limit(1);
  return rows.length > 0;
}

export async function readFirstData(projectId: string): Promise<FirstData> {
  const db = getDb();
  const [diagnostics, sdkLatestAt, modelCalls] = await Promise.all([
    getTracesIngestDiagnostics(projectId, db),
    latestSdkEventAt(projectId, db),
    hasModelCall(projectId, db),
  ]);
  return firstDataFrom({ diagnostics, sdkLatestAt, hasModelCalls: modelCalls });
}
