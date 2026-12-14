import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { PROJECT, type RunsFixture, runId, runsFixture } from "./clickhouse-runs-fixture";
import { findRun, loadRuns, traceIdsOf } from "./runs";

/**
 * The eval set's reads of trace events on ClickHouse (RTL-2267): a run named by its trace, each
 * run's trace, and the runs with their searches' text.
 */

let fixture: RunsFixture;

before(async () => {
  fixture = await runsFixture();
});

after(async () => {
  await fixture.close();
});

test("a run named by its trace id is the trace's first run", async () => {
  const found = await findRun(PROJECT, "trace-c", fixture.db);
  assert.deepEqual(found, { turnId: runId(3), traceId: "trace-c" });
  assert.equal(await findRun(PROJECT, "trace-x", fixture.db), null);
  assert.deepEqual(await findRun(PROJECT, runId(1), fixture.db), {
    turnId: runId(1),
    traceId: "trace-a",
  });
});

test("each run's trace, from its first step's event", async () => {
  const traces = Object.fromEntries(await traceIdsOf(PROJECT, [1, 2, 3, 5].map(runId), fixture.db));
  assert.deepEqual(traces, {
    [runId(1)]: "trace-a",
    [runId(2)]: "trace-b",
    [runId(3)]: "trace-c",
  });
});

test("the runs with their searches' text and traces", async () => {
  const runs = [...(await loadRuns(PROJECT, [1, 2, 5].map(runId), fixture.db)).entries()];
  assert.equal(runs.length, 3);
  assert.ok(JSON.stringify(runs).includes("find a hotel"));
});
