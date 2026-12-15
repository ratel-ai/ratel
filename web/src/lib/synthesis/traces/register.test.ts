import assert from "node:assert/strict";
import { test } from "node:test";
import { runDrainTick } from "@/lib/jobs/drain";
import type { BackgroundObservabilityDeps } from "@/lib/jobs/observability";
import { otlpRawPruneStep, refreshStep, tracesRegistration } from "./register";
import type { TraceSummaryRefreshResult } from "./summary-refresh";

const result = (spansScanned: number): TraceSummaryRefreshResult => ({
  spansScanned,
  tracesRecomputed: spansScanned ? 2 : 0,
  batches: spansScanned ? 1 : 0,
  caughtUp: true,
  lockContended: false,
});

test("traces register the raw prune, then the refresh, and the property fill job", () => {
  assert.deepEqual(Object.keys(tracesRegistration.jobs ?? {}), ["fill_trace_properties"]);
  assert.deepEqual(
    (tracesRegistration.drainSteps ?? []).map((s) => [s.name, s.phase, s.retentionOnly ?? false]),
    [
      ["otlp_raw_prune", "after", false],
      ["trace_summary_refresh", "after", false],
    ],
  );
});

/** One tick over the traces steps with a counting raw prune; returns the call order and the heartbeat. */
async function tick(retentionEnabled: boolean) {
  const calls: string[] = [];
  const heartbeats: Record<string, unknown>[] = [];
  const observability: BackgroundObservabilityDeps = {
    trackServerEvent: async (event, _context, properties) => {
      if (event === "cron_drain_completed") heartbeats.push(properties ?? {});
    },
    reportServerException: () => {},
    now: () => 0,
    logError: () => {},
  };
  const refresh = refreshStep(
    async () => {
      calls.push("refresh");
      return result(0);
    },
    async () => {},
  );
  const raw = otlpRawPruneStep(async () => {
    calls.push("raw");
    return 3;
  });
  await runDrainTick({
    steps: [raw, refresh],
    drainProjectJobs: async () => ({ done: 0, failed: 0 }),
    retentionEnabled,
    observability,
  });
  return { calls, heartbeat: heartbeats[0] ?? {} };
}

test("raw OTLP bodies expire whatever retention says, before the refresh", async () => {
  for (const retentionEnabled of [true, false]) {
    const { calls, heartbeat } = await tick(retentionEnabled);
    assert.deepEqual(calls, ["raw", "refresh"]);
    assert.equal(heartbeat.otlpRawExportsPruned, 3);
  }
});

test("the refresh step reports under upstream's heartbeat keys and emits its event when it did work", async () => {
  const events: unknown[] = [];
  const step = refreshStep(
    async () => result(10),
    async (...args) => {
      events.push(args);
    },
  );
  assert.deepEqual(await step.run(), {
    traceSummarySpansScanned: 10,
    traceSummariesRecomputed: 2,
    traceSummariesCaughtUp: true,
  });
  assert.deepEqual(events, [
    [
      "trace_summaries_refreshed",
      "system:cron",
      {
        spans_scanned: 10,
        traces_recomputed: 2,
        batches: 1,
        caught_up: true,
        lock_contended: false,
      },
    ],
  ]);
});

test("an idle refresh emits nothing", async () => {
  const events: unknown[] = [];
  await refreshStep(
    async () => result(0),
    async (...args) => {
      events.push(args);
    },
  ).run();
  assert.deepEqual(events, []);
});
