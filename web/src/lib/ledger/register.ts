import type { Registration } from "@/lib/contracts/registry";
import { clickHouseCopyStep, runOutboxCopy } from "@/lib/platform/clickhouse/write";
import { buildProjectTraceTurns, enqueueDueTraceTurnBuilds } from "./turns/build-job";
import { traceTasksOutboxCopy } from "./turns/clickhouse-write";
import { parseBuildJobRequest } from "./turns/queries";

/**
 * What the ledger contributes to the background machinery: the `build_trace_turns` job
 * and the cron safety net that enqueues one for every project with unbuilt events or
 * idle open turns, before the drain so the same tick runs what it enqueues. The step
 * reports under upstream's heartbeat key.
 */
export const ledgerRegistration: Registration = {
  jobs: {
    build_trace_turns: (job) =>
      buildProjectTraceTurns(job.projectId, {}, parseBuildJobRequest(job.payload)),
  },
  drainSteps: [
    {
      name: "trace_turns_build_enqueue",
      phase: "before",
      run: async () => ({ traceTurnBuildsEnqueued: (await enqueueDueTraceTurnBuilds()).enqueued }),
    },
    // The task lists of the traces whose turns changed, to ClickHouse (ADR-0024).
    clickHouseCopyStep("clickhouse_copy_trace_tasks", "traceTasks", [
      runOutboxCopy(traceTasksOutboxCopy),
    ]),
  ],
};
