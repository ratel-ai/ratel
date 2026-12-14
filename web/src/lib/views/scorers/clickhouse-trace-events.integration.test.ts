import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { telemetryReadStore, withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import {
  PROJECT,
  type RunsFixture,
  runsFixture,
  TASK,
} from "@/lib/views/eval-gate/clickhouse-runs-fixture";
import { openRunTraces, scorePresetTraces } from "./preset";
import type { ScorerTrace } from "./types";

/**
 * A task preset's reads of trace events give the same answer from ClickHouse as from Postgres
 * (RTL-2267): the closed run each trace belongs to (through its steps' events) and the traces
 * of open runs only. Without `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
const TRACES = ["trace-a", "trace-b", "trace-c", "trace-d", "trace-x"];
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

test("a preset scores each trace with its closed run", { skip }, async () => {
  const traces = TRACES.map((traceId) => ({ traceId }) as ScorerTrace);
  const outcomes = await same("scorePresetTraces", () =>
    scorePresetTraces(PROJECT, { preset: "max_tool_calls", max: 3 }, traces, [TASK], fixture.db),
  );
  assert.deepEqual(
    outcomes.map((outcome) => outcome.status),
    ["scored", "skipped", "scored", "scored", "skipped"],
  );
});

test("the traces of open runs only", { skip }, async () => {
  const open = await same("openRunTraces", async () =>
    [...(await openRunTraces(PROJECT, TRACES, [TASK], fixture.db))].sort(),
  );
  assert.deepEqual(open, ["trace-b"]);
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
