import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  PROJECT,
  type RunsFixture,
  runsFixture,
  TASK,
} from "@/lib/views/eval-gate/clickhouse-runs-fixture";
import { openRunTraces, scorePresetTraces } from "./preset";
import type { ScorerTrace } from "./types";

/**
 * A task preset's reads of trace events from ClickHouse (RTL-2267): the closed run each trace
 * belongs to (through its steps' events) and the traces of open runs only.
 */

const TRACES = ["trace-a", "trace-b", "trace-c", "trace-d", "trace-x"];
let fixture: RunsFixture;

before(async () => {
  fixture = await runsFixture();
});

after(async () => {
  await fixture.close();
});

test("a preset scores each trace with its closed run", async () => {
  const traces = TRACES.map((traceId) => ({ traceId }) as ScorerTrace);
  const outcomes = await scorePresetTraces(
    PROJECT,
    { preset: "max_tool_calls", max: 3 },
    traces,
    [TASK],
    fixture.db,
  );
  assert.deepEqual(
    outcomes.map((outcome) => outcome.status),
    ["scored", "skipped", "scored", "scored", "skipped"],
  );
});

test("the traces of open runs only", async () => {
  const open = [...(await openRunTraces(PROJECT, TRACES, [TASK], fixture.db))].sort();
  assert.deepEqual(open, ["trace-b"]);
});
