import assert from "node:assert/strict";
import { test } from "node:test";
import { type PersistSpansDeps, persistDecodedSpans } from "./ingest-spans";
import type { EventWithMetric } from "./queries";
import type { OtelSpanRow } from "./span-rows";
import type { AttrMap, DecodedSpan } from "./types";

/**
 * Issue #793: a Codex CLI trace export has no `gen_ai.*` key. Its model responses and tool runs
 * are `codex.*` span events (`normalize-codex.ts`). Ingest stores them as model calls and tool
 * calls of the Codex conversation.
 */

const CONVERSATION = "0199a7c4-5b1e-7c32-9d1f-3a2b4c5d6e7f";

function codexEvent(name: string, timeUnixMs: number, attributes: AttrMap) {
  return {
    name: "event codex-rs/otel/src/events.rs:1",
    timeUnixMs,
    attributes: {
      "event.name": name,
      "conversation.id": CONVERSATION,
      model: "gpt-5-codex",
      ...attributes,
    },
  };
}

function turnSpan(): DecodedSpan {
  return {
    traceId: "a".repeat(32),
    spanId: "b".repeat(16),
    parentSpanId: null,
    name: "session_task.turn",
    kind: 1,
    startUnixMs: 1_700_000_000_000,
    endUnixMs: 1_700_000_009_000,
    attributes: {},
    events: [
      codexEvent("codex.sse_event", 1_700_000_003_000, {
        "event.kind": "response.completed",
        input_token_count: "1200",
        output_token_count: "180",
        cached_token_count: 1000,
      }),
      codexEvent("codex.tool_result", 1_700_000_003_400, {
        tool_name: "shell",
        call_id: "call_abc",
        duration_ms: "250",
        success: "true",
      }),
    ],
    statusCode: 0,
    resourceAttributes: { "service.name": "codex_cli_rs" },
    scopeName: "codex_otel",
  };
}

function harness() {
  const h = { spanRows: [] as OtelSpanRow[], eventRows: [] as EventWithMetric[] };
  const deps = {
    insertEventsWithMetrics: async (_projectId: string, rows: EventWithMetric[]) => {
      h.eventRows.push(...rows);
      return rows.length;
    },
    insertTraceEvents: async (_projectId: string, rows: unknown[]) => ({ accepted: rows.length }),
    insertOtelSpans: async (_projectId: string, rows: OtelSpanRow[]) => {
      h.spanRows.push(...rows);
      return { accepted: rows.length };
    },
    agentSpanDedupe: null,
    logError: () => {},
    captureFailure: () => {},
  } as unknown as PersistSpansDeps;
  return { h, deps };
}

test("a Codex turn is stored with its model call, its tokens and its tool call", async () => {
  const { h, deps } = harness();
  const result = await persistDecodedSpans(
    [turnSpan()],
    { projectId: "project-1", organization: null, endpoint: "/v1/traces" },
    deps,
  );
  assert.ok(result.ok);
  assert.equal(result.calls, 1);

  assert.equal(h.eventRows.length, 1);
  const { event, metric } = h.eventRows[0];
  assert.equal(event.model, "gpt-5-codex");
  assert.equal(event.inputTokens, 1200);
  assert.equal(event.outputTokens, 180);
  assert.equal(metric.toolsByName?.shell?.calls, 1);

  // The turn span is kept, with a model call and a tool call of the conversation under it.
  assert.equal(h.spanRows.length, 3);
  const tool = h.spanRows.find((row) => row.name === "execute_tool shell");
  assert.ok(tool);
  assert.equal(tool.sessionId, CONVERSATION);
});
