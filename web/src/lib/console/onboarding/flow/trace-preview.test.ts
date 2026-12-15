import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunTimelineSpan } from "@/lib/views/traces/run-timeline";
import { firstTracePreview, firstTraceRead, tracePreview } from "./trace-preview";

const span = (over: Partial<RunTimelineSpan>): RunTimelineSpan => ({
  spanId: "s",
  parentSpanId: null,
  name: "span",
  spanClass: "other",
  statusCode: 0,
  startedAt: "2026-12-11T14:00:00.000Z",
  endedAt: "2026-12-11T14:00:02.000Z",
  durationMs: 2000,
  attributes: {},
  ...over,
});

test("the traces step previews the newest trace: its run, from the spans the trace page reads", async () => {
  const asked: string[] = [];
  const preview = await firstTracePreview("p-1", {
    latestTraceId: async () => "t-9",
    spans: async (_projectId, traceId) => {
      asked.push(traceId);
      return [
        span({ spanId: "root", name: "invoke_agent support", operationName: "invoke_agent" }),
        span({
          spanId: "tool",
          parentSpanId: "root",
          name: "execute_tool lookup_order",
          operationName: "execute_tool",
          spanClass: "tool",
          attributes: { "gen_ai.tool.name": "lookup_order" },
          startedAt: "2026-12-11T14:00:00.500Z",
          endedAt: "2026-12-11T14:00:01.000Z",
          durationMs: 500,
        }),
      ];
    },
  });
  assert.deepEqual(asked, ["t-9"]);
  assert.ok(preview);
  assert.equal(preview.outcome, "ok");
});

test("no trace yet, or a trace that cannot be read, previews nothing", async () => {
  assert.equal(
    await firstTracePreview("p-1", { latestTraceId: async () => null, spans: async () => [] }),
    null,
  );
  assert.equal(
    await firstTracePreview("p-1", { latestTraceId: async () => "t-1", spans: async () => null }),
    null,
  );
});

test("one trace by its id: the sample step shows a run behind its finding", async () => {
  const asked: string[] = [];
  const preview = await tracePreview("p-demo", "t-failed", {
    spans: async (projectId, traceId) => {
      asked.push(`${projectId}:${traceId}`);
      return [span({ spanId: "root", name: "invoke_agent site", operationName: "invoke_agent" })];
    },
  });
  assert.deepEqual(asked, ["p-demo:t-failed"]);
  assert.ok(preview);
  assert.equal(await tracePreview("p-demo", "t-gone", { spans: async () => null }), null);
});

test("the first trace is read once for its run and its check", async () => {
  let reads = 0;
  const read = await firstTraceRead("p-1", {
    latestTraceId: async () => "t-1",
    spans: async () => {
      reads += 1;
      return [span({ spanId: "chat", name: "chat test-model", operationName: "chat" })];
    },
  });
  assert.equal(reads, 1);
  assert.equal(read?.test, false);
  assert.deepEqual(
    read?.check.map((item) => [item.id, item.ok]),
    [
      ["model", true],
      ["tools", false],
    ],
  );
  assert.equal(
    await firstTraceRead("p-1", { latestTraceId: async () => null, spans: async () => [] }),
    null,
  );
});

test("the console's test trace is told from an agent's own", async () => {
  const read = await firstTraceRead("p-1", {
    latestTraceId: async () => "t-test",
    spans: async () => [span({ operationName: "chat", attributes: { "ratel.test_trace": true } })],
  });
  assert.equal(read?.test, true);
});
