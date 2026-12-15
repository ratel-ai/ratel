import type { DrainStep, Registration } from "@/lib/contracts/registry";
import { FILL_TRACE_PROPERTIES_JOB, fillPayloadNames } from "@/lib/ingest/properties/fill";
import { createBackgroundObservability } from "@/lib/jobs/observability";
import { getDb } from "@/lib/platform/db/client";
import { backfillTraceProperties } from "./property-backfill";
import { pruneExpiredOtlpRawExports } from "./queries";
import { refreshTraceSummaries, type TraceSummaryRefreshResult } from "./summary-refresh";

type TrackSystemEvent = ReturnType<typeof createBackgroundObservability>["trackSystemEvent"];

/** Folds newly received spans into the trace summaries; reports under upstream's heartbeat keys. */
export function refreshStep(
  refresh: () => Promise<TraceSummaryRefreshResult> = () => refreshTraceSummaries(),
  track: TrackSystemEvent = createBackgroundObservability().trackSystemEvent,
): DrainStep {
  return {
    name: "trace_summary_refresh",
    phase: "after",
    run: async () => {
      const r = await refresh();
      if (r.spansScanned > 0) {
        await track("trace_summaries_refreshed", "system:cron", {
          spans_scanned: r.spansScanned,
          traces_recomputed: r.tracesRecomputed,
          batches: r.batches,
          caught_up: r.caughtUp,
          lock_contended: r.lockContended,
        });
      }
      return {
        traceSummarySpansScanned: r.spansScanned,
        traceSummariesRecomputed: r.tracesRecomputed,
        traceSummariesCaughtUp: r.caughtUp,
      };
    },
  };
}

/**
 * Raw OTLP request bodies (RC-404): one bounded batch past `OTLP_RAW_RETENTION_DAYS`. They are a
 * capped debugging buffer, not telemetry the quality history needs, so they expire whatever
 * `DATA_RETENTION_ENABLED` says (no `retentionOnly`), as upstream runs it.
 */
export function otlpRawPruneStep(
  prune: () => Promise<number> = () => pruneExpiredOtlpRawExports(),
): DrainStep {
  return {
    name: "otlp_raw_prune",
    phase: "after",
    run: async () => ({ otlpRawExportsPruned: await prune() }),
  };
}

// The raw prune runs first, then the refresh. The retention of spans, logs and summaries is
// ClickHouse's (`platform/clickhouse/upkeep.ts`).
export const tracesRegistration: Registration = {
  jobs: {
    // RTL-395: the stored traces of the raw store's window get a newly indexed property's values.
    [FILL_TRACE_PROPERTIES_JOB]: (job) => {
      const names = fillPayloadNames(job.payload);
      if (names.length === 0) return Promise.resolve({ skipped: "no property names" });
      return backfillTraceProperties(getDb(), { projectId: job.projectId, names, apply: true });
    },
  },
  drainSteps: [otlpRawPruneStep(), refreshStep()],
};
