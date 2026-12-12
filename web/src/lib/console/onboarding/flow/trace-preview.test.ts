import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunTimelineSpan } from "@/lib/views/traces/run-timeline";
import { firstTracePreview } from "./trace-preview";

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
