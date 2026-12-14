import type { Registration } from "@/lib/contracts/registry";
import { pruneExpiredRuntimeEventRejects, pruneExpiredTraceEventCommits } from "./maintenance";

/**
 * What runtime-event ingest contributes to the drain: the retention of reject metadata and of
 * `trace_event_commits`, one bounded batch each per tick, run only when the operator has turned
 * retention deletion on. The events themselves expire in ClickHouse (`platform/clickhouse/upkeep.ts`).
 */
export const ingestTraceEventsRegistration: Registration = {
  drainSteps: [
    {
      name: "runtime_event_rejects_prune",
      phase: "after",
      retentionOnly: true,
      run: async () => ({
        runtimeEventRejectsPruned: await pruneExpiredRuntimeEventRejects(),
        traceEventCommitsPruned: await pruneExpiredTraceEventCommits(),
      }),
    },
  ],
};
