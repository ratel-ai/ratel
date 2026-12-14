import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { telemetryReadStore, withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import { PROJECT, type RunsFixture, runId, runsFixture } from "./clickhouse-runs-fixture";
import { findRun, loadRuns, traceIdsOf } from "./runs";

/**
 * The eval set's reads of trace events give the same answer from ClickHouse as from Postgres
 * (RTL-2267): a run named by its trace, each run's trace, and the runs with their searches' text.
 * Without `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
let fixture: RunsFixture;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  fixture = await runsFixture();
  restore = await setClickHouseForWrites(fixture.ch.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await fixture.close();
});

test("a run named by its trace id is the trace's first run", { skip }, async () => {
  const found = await same("findRun", () => findRun(PROJECT, "trace-c", fixture.db));
  assert.deepEqual(found, { turnId: runId(3), traceId: "trace-c" });
  assert.equal(await same("findRun none", () => findRun(PROJECT, "trace-x", fixture.db)), null);
  await same("findRun by id", () => findRun(PROJECT, runId(1), fixture.db));
});

test("each run's trace, from its first step's event", { skip }, async () => {
  const traces = await same("traceIdsOf", async () =>
    Object.fromEntries(await traceIdsOf(PROJECT, [1, 2, 3, 5].map(runId), fixture.db)),
  );
  assert.deepEqual(traces, {
    [runId(1)]: "trace-a",
    [runId(2)]: "trace-b",
    [runId(3)]: "trace-c",
  });
});

test("the runs with their searches' text and traces", { skip }, async () => {
  const runs = await same("loadRuns", async () =>
    [...(await loadRuns(PROJECT, [1, 2, 5].map(runId), fixture.db)).entries()].sort(),
  );
  assert.equal(runs.length, 3);
  assert.ok(JSON.stringify(runs).includes("find a hotel"));
});

async function same<T>(label: string, read: () => Promise<T>): Promise<T> {
  const pg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", () => {
    assert.equal(telemetryReadStore(), "clickhouse");
    return read();
  });
  assert.deepEqual(fromCh, pg, label);
  return pg;
}
