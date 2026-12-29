import assert from "node:assert/strict";
import { test } from "node:test";
import { events } from "@/lib/ingest/otlp/schema";
import { CLICKHOUSE_SKIP } from "@/lib/platform/clickhouse/test-support";
import { PROJECT, runId, runsFixture } from "@/lib/views/eval-gate/clickhouse-runs-fixture";
import { readRecording } from "@/lib/views/eval-gate/replay";
import type { HarnessDb } from "../queries";
import { loadRecordings } from "./recordings";

test("the stored model calls of a turn give its prompt, tools and model", {
  skip: CLICKHOUSE_SKIP,
}, async (t) => {
  const { db: evalDb, close } = await runsFixture();
  t.after(close);
  const db = evalDb as unknown as HarnessDb;
  await db.insert(events).values({
    projectId: PROJECT,
    provider: "openai",
    model: "gpt-5",
    traceId: "trace-a",
    occurredAt: new Date("2026-11-02T09:01:05Z"),
    payload: {
      provider: "openai",
      model: "gpt-5",
      ts: "2026-11-02T09:01:05Z",
      system: "You book hotels.",
      tools: [{ name: "book" }],
      messages: [
        { role: "user", content: "Book it" },
        { role: "assistant", content: "Done." },
      ],
    },
  } as never);
  const recordings = await loadRecordings(PROJECT, [runId(1), runId(3)], db);
  assert.deepEqual([...recordings.keys()].sort(), [runId(1), runId(3)]);
  const first = recordings.get(runId(1));
  const recording = first && readRecording(first.run, first.calls);
  assert.deepEqual(
    [recording?.system, recording?.model, recording?.tools.map(({ name }) => name)],
    ["You book hotels.", "gpt-5", ["book"]],
  );
  assert.deepEqual(recordings.get(runId(3))?.calls, [], "a turn with no stored model call");
});
