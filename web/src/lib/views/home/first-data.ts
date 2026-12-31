import { OTLP_MODEL_CALL } from "@/lib/ingest/otlp/derive-model-calls";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import {
  getTracesIngestDiagnostics,
  type TracesIngestDiagnostics,
} from "@/lib/synthesis/traces/queries";
import { latestSdkEventAt } from "@/lib/views/home/overview-reads";

/**
 * Whether a project has its first data yet, and whether its spans carry model calls. The traces card
 * of the setup polls the first half, so that the first run takes its place without a reload; the
 * Overview reads the second to say why spans that arrived give no cost, tokens or intents.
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

/** One lookup on ClickHouse: any model call the project's spans gave. */
export async function hasModelCall(projectId: string): Promise<boolean> {
  const rows = await chRows<{ one: number }>(
    await telemetryReadClient(),
    ch`SELECT 1 AS one FROM trace_events FINAL
      WHERE project_id = ${projectId} AND type = ${OTLP_MODEL_CALL} LIMIT 1`,
  );
  return rows.length > 0;
}

export async function readFirstData(projectId: string): Promise<FirstData> {
  const db = getDb();
  const [diagnostics, sdkLatestAt, modelCalls] = await Promise.all([
    getTracesIngestDiagnostics(projectId, db),
    latestSdkEventAt(projectId),
    hasModelCall(projectId),
  ]);
  return firstDataFrom({ diagnostics, sdkLatestAt, hasModelCalls: modelCalls });
}

/** The attribute of the console's test span (`console/onboarding/test-trace.ts`). */
const TEST_TRACE_ATTRIBUTE = "ratel.test_trace";

/**
 * Whether the project has data of its own agent: anything that arrived, but for the console's test
 * trace, which proves the address and the key only.
 */
export async function ownDataArrived(projectId: string): Promise<boolean> {
  const first = await readFirstData(projectId);
  if (!first.arrived || !first.hasSpans) return first.arrived;
  const [traceId, sdkLatestAt] = await Promise.all([
    firstOwnTraceId(projectId),
    latestSdkEventAt(projectId),
  ]);
  return traceId !== null || sdkLatestAt !== null;
}

/** The project's oldest trace that is not a test of the console; null with none. */
export async function firstOwnTraceId(projectId: string): Promise<string | null> {
  const [row] = await chRows<{ trace_id: string }>(
    await telemetryReadClient(),
    ch`SELECT trace_id FROM spans FINAL
      WHERE project_id = ${projectId} AND NOT mapContains(attributes, ${TEST_TRACE_ATTRIBUTE})
      ORDER BY toDate(started_at), started_at LIMIT 1`,
  );
  return row?.trace_id ?? null;
}
