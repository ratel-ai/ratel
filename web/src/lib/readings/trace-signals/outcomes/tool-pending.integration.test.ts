import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { seedTraceEvents, seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import { toolPending } from "@/lib/readings/trace-signals/outcomes/endings/tool-pending";
import {
  loadRunEndings,
  loadRunToolCalls,
} from "@/lib/readings/trace-signals/outcomes/run-queries";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";

/**
 * The pending-tool reading against a real ClickHouse: each run's model calls
 * and the start of each of its tool calls, and the turns whose run stopped
 * after its last model call asked for a tool that never started.
 */

const AT = Date.parse("2026-09-02T09:00:00Z");

async function modelCall(traceId: string, offsetMs: number, finishReason: string) {
  const at = new Date(AT + offsetMs);
  await seedTraceEvents([
    {
      id: randomUUID(),
      projectId: PROJECT_ID,
      type: "otlp_model_call",
      sessionId: "ses-2",
      occurredAt: at,
      receivedAt: at,
      clientEventId: randomUUID(),
      traceId,
      outputTokens: 30,
      payload: { finish_reason: finishReason },
    },
  ]);
}

async function toolCall(traceId: string, offsetMs: number) {
  const at = new Date(AT + offsetMs);
  await seedTraceEvents([
    {
      id: randomUUID(),
      projectId: PROJECT_ID,
      type: "invoke_end",
      sessionId: "ses-2",
      toolId: "save_item",
      occurredAt: at,
      receivedAt: at,
      clientEventId: randomUUID(),
      traceId,
      payload: { type: "invoke_end", tool_id: "save_item" },
    },
  ]);
}

test("a run whose last model call asked for a tool that never started is tool_pending; a run whose tool ran, or that failed, is not", async () => {
  await setupDb();
  // Asked for a tool, ran it, asked again (Vercel's spelling), then stopped: a step cap.
  await modelCall("trace-pending", 0, "tool-calls");
  await toolCall("trace-pending", 1_000);
  await modelCall("trace-pending", 2_000, "tool-calls");
  // Asked, and the tool started: the run ended on a terminal tool.
  await modelCall("trace-ran", 0, "tool_calls");
  await toolCall("trace-ran", 1_000);
  // Asked and stopped, with an error on the run: a failure already.
  await modelCall("trace-failed", 0, "function_call");
  // Answered.
  await modelCall("trace-answered", 0, "tool_calls");
  await toolCall("trace-answered", 1_000);
  await modelCall("trace-answered", 2_000, "stop");
  await seedTraceSummaries([
    {
      projectId: PROJECT_ID,
      traceId: "trace-failed",
      startedAt: new Date(AT),
      durationMs: 1000,
      hasError: true,
      inputTokens: 100,
      outputTokens: 30,
      costUsd: "0",
      sessionId: "ses-2",
      spansMaxReceivedAt: new Date(AT),
    },
  ]);

  const ids = ["trace-pending", "trace-ran", "trace-failed", "trace-answered"];
  const runs = await loadRunEndings(PROJECT_ID, ids);
  const tools = await loadRunToolCalls(PROJECT_ID, ids);
  assert.deepEqual(
    tools.get("trace-pending")?.map((call) => call.at),
    [AT + 1_000],
  );
  const turns = ids.map((runId) => ({ turnId: `turn-${runId}`, sessionId: "ses-2", runId }));
  const read = await toolPending.read(turns, {
    projectId: PROJECT_ID,
    runs,
    endingsRead: "finish_reason",
    toolCalls: async () => tools,
    pendingTools: async (ids) => new Map(ids.map((id) => [id, ["save_item"]])),
  });
  assert.deepEqual([...read], [["turn-trace-pending", "tool_pending"]]);
});
