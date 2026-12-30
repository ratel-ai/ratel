import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveToolInvocations } from "@/lib/ingest/otlp/derive-tools";
import type { DecodedSpan } from "@/lib/ingest/otlp/types";
import { DEV_TRACE_SIGNALS_HASH_SALT } from "@/lib/ledger/hash";
import { buildTurns } from "@/lib/ledger/turns/build-turn";
import { normalizeEvents } from "@/lib/ledger/turns/normalize";
import { asTurnEventRow, toolSequence } from "@/lib/ledger/turns/real-fixtures";

/**
 * Claude Code sets the error status on a tool's `claude_code.tool.execution` child, never on the
 * `claude_code.tool` span itself: the turn must still count the failed call (#850).
 */

const T0 = Date.UTC(2026, 11, 21, 12, 0, 0);
const TRACE = "c".repeat(32);

function span(id: string, over: Partial<DecodedSpan>): DecodedSpan {
  return {
    traceId: TRACE,
    spanId: id.repeat(16),
    parentSpanId: null,
    name: "claude_code.interaction",
    kind: 1,
    startUnixMs: T0,
    endUnixMs: T0 + 200,
    attributes: { "session.id": "session-1" },
    events: [],
    statusCode: 0,
    resourceAttributes: { "service.name": "claude-code" },
    scopeName: null,
    ...over,
  };
}

function toolCall(ids: [string, string], atMs: number, failed: boolean): DecodedSpan[] {
  const times = { startUnixMs: T0 + atMs, endUnixMs: T0 + atMs + 100 };
  return [
    span(ids[1], {
      ...times,
      parentSpanId: ids[0].repeat(16),
      name: "claude_code.tool.execution",
      statusCode: failed ? 2 : 1,
      attributes: failed ? { success: false, error_class: "ShellError" } : { success: true },
    }),
    span(ids[0], {
      ...times,
      parentSpanId: "1".repeat(16),
      name: "claude_code.tool",
      attributes: {
        "session.id": "session-1",
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": "Bash",
        "gen_ai.tool.call.id": `toolu_${ids[0]}`,
      },
    }),
  ];
}

test("a failed Claude Code tool call counts as the turn's error, and the retry that worked does not", () => {
  const spans = [
    ...toolCall(["2", "3"], 0, true),
    ...toolCall(["4", "5"], 1_000, false),
    span("1", { endUnixMs: T0 + 2_000 }),
  ];
  const receivedAt = new Date(T0 + 3_000);
  const events = normalizeEvents(
    deriveToolInvocations(spans).map((row) => asTurnEventRow(row, receivedAt)),
    new Map(),
    { salt: DEV_TRACE_SIGNALS_HASH_SALT },
  );
  const { turns } = buildTurns({ stored: [], events, now: new Date(T0 + 24 * 3_600_000) });

  assert.equal(turns.length, 1);
  assert.equal(turns[0].errorCount, 1);
  assert.deepEqual(toolSequence(turns[0]), ["Bash!", "Bash"]);
});
