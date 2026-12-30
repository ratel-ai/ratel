import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { hiddenError } from "@/lib/readings/trace-signals/outcomes/endings/hidden-error";
import { CANT_TELL } from "@/lib/readings/trace-signals/outcomes/endings/types";
import { loadRunToolCalls } from "@/lib/readings/trace-signals/outcomes/run-queries";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";

/**
 * The hidden-error reading against a real ClickHouse: each run's tool calls in
 * order with whether they reported OK and their `result_error` class (closed
 * values only), and the turns whose run ends on an unretried hidden error.
 */

const AT = Date.parse("2026-09-01T09:00:00Z");

let seeded: Promise<void> | null = null;

async function toolCall(
  traceId: string,
  offsetMs: number,
  toolId: string,
  fields: { error?: string; resultError?: string; captured?: boolean } = {},
) {
  const at = new Date(AT + offsetMs);
  await seedTraceEvents([
    {
      id: randomUUID(),
      projectId: PROJECT_ID,
      type: fields.error ? "invoke_error" : "invoke_end",
      sessionId: "ses-1",
      toolId,
      occurredAt: at,
      receivedAt: at,
      clientEventId: randomUUID(),
      traceId,
      errorMessage: fields.error ?? null,
      payload: {
        type: fields.error ? "invoke_error" : "invoke_end",
        tool_id: toolId,
        ...(fields.captured === false ? {} : { result_empty: false }),
        ...(fields.resultError ? { result_error: fields.resultError } : {}),
      },
    },
  ]);
}

function seed(): Promise<void> {
  seeded ??= (async () => {
    await setupDb();
    // Went on past a denied save: the save's last word is the hidden error.
    await toolCall("trace-hidden", 0, "list_items");
    await toolCall("trace-hidden", 1_000, "update_item", { resultError: "denied" });
    await toolCall("trace-hidden", 2_000, "read_item");
    // Tried again at once, and it worked.
    await toolCall("trace-retried", 0, "update_item", { resultError: "error" });
    await toolCall("trace-retried", 1_000, "update_item");
    // Ingested before result_error existed: no class, never read.
    await toolCall("trace-old", 0, "update_item", { captured: false });
    // A failed call says so itself; a class ingest never writes is not loaded.
    await toolCall("trace-failed-call", 0, "update_item", { error: "Error: name is required" });
    await toolCall("trace-odd", 0, "update_item", { resultError: "something else" });
  })();
  return seeded;
}

test("each run's tool calls come back in order, with only the closed error classes", async () => {
  await seed();
  const runs = await loadRunToolCalls(PROJECT_ID, [
    "trace-hidden",
    "trace-retried",
    "trace-old",
    "trace-failed-call",
    "trace-odd",
    "trace-none",
  ]);
  assert.deepEqual(runs.get("trace-hidden"), [
    { toolId: "list_items", traceId: "trace-hidden", at: AT, ok: true, resultError: null },
    {
      toolId: "update_item",
      traceId: "trace-hidden",
      at: AT + 1_000,
      ok: true,
      resultError: "denied",
    },
    { toolId: "read_item", traceId: "trace-hidden", at: AT + 2_000, ok: true, resultError: null },
  ]);
  assert.deepEqual(
    runs.get("trace-retried")?.map((call) => call.resultError),
    ["error", null],
  );
  assert.equal(runs.get("trace-failed-call")?.[0]?.ok, false);
  assert.equal(runs.get("trace-odd")?.[0]?.resultError, null);
  assert.equal(runs.has("trace-none"), false);
});

test("only the turn whose changing call holds an unretried hidden error is in doubt", async () => {
  await seed();
  const ids = ["trace-hidden", "trace-retried", "trace-old", "trace-failed-call", "trace-odd"];
  const turns = ids.map((runId) => ({ turnId: `turn-${runId}`, sessionId: "ses-1", runId }));
  const read = await hiddenError.read(turns, {
    projectId: PROJECT_ID,
    runs: new Map(),
    endingsRead: null,
    toolCalls: () => loadRunToolCalls(PROJECT_ID, ids),
  });
  assert.deepEqual([...read], [["turn-trace-hidden", CANT_TELL]]);
});
