import { deterministicEventId } from "@/lib/ingest/trace-events/parse";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import {
  type ExperimentDetectionAggregates,
  foldExperimentTraceArms,
} from "@/lib/synthesis/experiments/fold";
import type { ExperimentQueries, ExperimentWindow } from "@/lib/synthesis/experiments/service";
import type {
  ArmMetricAggregate,
  ArmSearchSpan,
  ExperimentArmAggregate,
  MultiArmTraceCount,
} from "@/lib/synthesis/experiments/types";
import * as fromClickHouse from "./clickhouse/experiment-queries";
import {
  getExperimentConversionMetrics,
  getExperimentLifecycleDiagnostics,
  listExperimentLifecycleArmMetrics,
} from "./experiment-lifecycle-queries";

/**
 * The experiment reads: the spans, logs and search hits of the experiment traces, on ClickHouse
 * (`clickhouse/experiment-queries.ts`).
 */

/** The Postgres handle the callers pass; the experiment reads take none. */
export type ExperimentQueriesDb = Pick<
  ReturnType<typeof getDb>,
  "select" | "selectDistinct" | "selectDistinctOn"
>;

const HIT_QUERY_BATCH_SIZE = 100;

/** The experiment reads. `_db` is unused: every read is on ClickHouse. */
export function createExperimentQueries(_db?: ExperimentQueriesDb): ExperimentQueries {
  return experimentQueries;
}

export const experimentQueries = {
  listExperimentDetectionAggregates,
  getArmMetricAggregates,
  listArmSearchSpans,
  listExperimentLifecycleArmMetrics,
  getExperimentLifecycleDiagnostics,
  getExperimentConversionMetrics,
} satisfies ExperimentQueries;

// Both experiment-detection rollups (per-arm aggregates + multi-arm trace counts) fold out of one
// read of the experiment-tagged spans of the selected roots. The `listExperimentArmAggregates` /
// `countMultiArmTraces` wrappers stay exported so their integration tests keep asserting each half
// in isolation.
export async function listExperimentDetectionAggregates(
  projectId: string,
  window: ExperimentWindow,
): Promise<ExperimentDetectionAggregates> {
  return foldExperimentTraceArms(
    await fromClickHouse.listExperimentTraceArms(await telemetryReadClient(), projectId, window),
  );
}

export async function listExperimentArmAggregates(
  projectId: string,
  window: ExperimentWindow,
): Promise<ExperimentArmAggregate[]> {
  return (await listExperimentDetectionAggregates(projectId, window)).armAggregates;
}

export async function countMultiArmTraces(
  projectId: string,
  window: ExperimentWindow,
): Promise<MultiArmTraceCount[]> {
  return (await listExperimentDetectionAggregates(projectId, window)).multiArmCounts;
}

export async function getArmMetricAggregates(
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
): Promise<ArmMetricAggregate[]> {
  return fromClickHouse.getArmMetricAggregates(
    await telemetryReadClient(),
    projectId,
    experimentName,
    window,
  );
}

export async function listArmSearchSpans(
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
): Promise<ArmSearchSpan[]> {
  const clickHouse = await telemetryReadClient();
  const rows = await fromClickHouse.listArmSearchSpanRows(
    clickHouse,
    projectId,
    experimentName,
    window,
  );
  const searchSpans: ArmSearchSpan[] = rows.map((row) => ({ ...row, hits: [] }));

  // The hits of the search spans' events, from ClickHouse `trace_event_hits` (RTL-2268).
  for (let offset = 0; offset < searchSpans.length; offset += HIT_QUERY_BATCH_SIZE) {
    const spansByEventId = new Map<string, ArmSearchSpan[]>();
    for (const span of searchSpans.slice(offset, offset + HIT_QUERY_BATCH_SIZE)) {
      const eventId = deterministicEventId(projectId, `otlp:span:${span.traceId}:${span.spanId}`);
      const eventSpans = spansByEventId.get(eventId) ?? [];
      eventSpans.push(span);
      spansByEventId.set(eventId, eventSpans);
    }
    const eventIds = [...spansByEventId.keys()];
    const hitRows = await chRows<ArmSearchHitRow>(
      clickHouse,
      ch`SELECT trace_event_id AS traceEventId, rank, target_type AS targetType,
          target_id AS targetId, score
        FROM trace_event_hits FINAL
        WHERE project_id = ${projectId} AND trace_event_id IN ${eventIds}
          AND target_type IN ('tool', 'skill')
        ORDER BY trace_event_id, rank, target_type, target_id`,
    );

    for (const hit of hitRows) {
      if (hit.targetType !== "tool" && hit.targetType !== "skill") continue;
      for (const span of spansByEventId.get(hit.traceEventId) ?? []) {
        span.hits.push({
          type: hit.targetType,
          id: hit.targetId,
          rank: hit.rank,
          score: hit.score,
        });
      }
    }
  }

  return searchSpans;
}

type ArmSearchHitRow = {
  traceEventId: string;
  rank: number;
  targetType: string;
  targetId: string;
  score: number | null;
};
