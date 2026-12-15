import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { loadExperimentSearches } from "@/lib/readings/trace-signals/signals/analysis-context";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";

const AT = new Date("2026-09-01T09:00:00Z");

test("experiment events are read by session, in the range, and nothing else is", async () => {
  await setupDb();
  const insert = (type: string, session: string, at: Date) =>
    seedTraceEvents([
      {
        id: randomUUID(),
        projectId: PROJECT_ID,
        type,
        sessionId: session,
        occurredAt: at,
        receivedAt: at,
        clientEventId: randomUUID(),
        payload: {},
      },
    ]);
  await insert("experiment_results", "s-1", AT);
  await insert("experiment_comparison", "s-1", new Date(AT.getTime() - 5_000));
  await insert("invoke_start", "s-1", AT);
  // `_` is a LIKE wildcard: a type that only looks like the prefix is not one.
  await insert("experimentXresults", "s-3", AT);
  await insert("experiment_results", "s-2", new Date("2026-07-01T00:00:00Z"));
  const found = await loadExperimentSearches(PROJECT_ID, {
    from: new Date("2026-08-01T00:00:00Z"),
    to: new Date("2026-09-02T00:00:00Z"),
  });
  assert.deepEqual([...found.entries()], [["s-1", [AT.getTime() - 5_000, AT.getTime()]]]);
});
