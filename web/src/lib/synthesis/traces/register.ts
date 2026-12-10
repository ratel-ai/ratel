import type { DrainStep, Registration } from "@/lib/contracts/registry";
import { FILL_TRACE_PROPERTIES_JOB, fillPayloadNames } from "@/lib/ingest/properties/fill";
import { createBackgroundObservability } from "@/lib/jobs/observability";
import { clickHouseCopyStep, runOutboxCopy } from "@/lib/platform/clickhouse/write";
import { getDb } from "@/lib/platform/db/client";
import { tracesOutboxCopy } from "./clickhouse-write";
import { backfillTraceProperties } from "./property-backfill";
import {
  pruneExpiredOtelLogs,
  pruneExpiredOtelSpans,
  pruneExpiredOtlpRawExports,
  pruneExpiredTraceSummaries,
} from "./queries";
import { refreshTraceSummaries, type TraceSummaryRefreshResult } from "./summary-refresh";

type TrackSystemEvent = ReturnType<typeof createBackgroundObservability>["trackSystemEvent"];

/** Folds newly received spans into `otel_trace_summaries`; reports under upstream's heartbeat keys. */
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

type RetentionPrunes = {
  pruneExpiredOtelSpans: () => Promise<number>;
  pruneExpiredOtelLogs: () => Promise<number>;
  pruneExpiredTraceSummaries: () => Promise<number>;
};

/**
 * The three retention passes over received telemetry, one bounded batch each per tick, run only
 * when the operator has turned retention deletion on. The step results keep upstream's heartbeat
 * keys.
 */
export function retentionSteps(
  prunes: RetentionPrunes = {
    pruneExpiredOtelSpans: () => pruneExpiredOtelSpans(),
    pruneExpiredOtelLogs: () => pruneExpiredOtelLogs(),
    pruneExpiredTraceSummaries: () => pruneExpiredTraceSummaries(),
  },
): { spans: DrainStep; logs: DrainStep; summaries: DrainStep } {
  return {
    spans: {
      name: "otel_spans_prune",
      phase: "after",
      retentionOnly: true,
      run: async () => ({ otelSpansPruned: await prunes.pruneExpiredOtelSpans() }),
    },
    logs: {
      name: "otel_logs_prune",
      phase: "after",
      retentionOnly: true,
      run: async () => ({ otelLogsPruned: await prunes.pruneExpiredOtelLogs() }),
    },
    summaries: {
      name: "trace_summary_prune",
      phase: "after",
      retentionOnly: true,
      run: async () => ({ traceSummariesPruned: await prunes.pruneExpiredTraceSummaries() }),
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

const retention = retentionSteps();

// Upstream's order: the raw prune runs first, then spans and logs are pruned before the refresh,
// summaries after it.
export const tracesRegistration: Registration = {
  jobs: {
    // RTL-395: the stored traces of the raw store's window get a newly indexed property's values.
    [FILL_TRACE_PROPERTIES_JOB]: (job) => {
      const names = fillPayloadNames(job.payload);
      if (names.length === 0) return Promise.resolve({ skipped: "no property names" });
      return backfillTraceProperties(getDb(), { projectId: job.projectId, names, apply: true });
    },
  },
  drainSteps: [
    otlpRawPruneStep(),
    retention.spans,
    retention.logs,
    refreshStep(),
    // The summaries the refresh wrote, to ClickHouse (ADR-0024).
    clickHouseCopyStep("clickhouse_copy_traces", "traces", [runOutboxCopy(tracesOutboxCopy)]),
    retention.summaries,
  ],
};
