import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveToolInvocations, resultFailureOf } from "./derive-tools";
import type { DecodedSpan } from "./types";

/**
 * A tool can return the record of something that failed: a span, a run, an order. The call that
 * read it worked. Only a result that reports on the call itself makes the call a failure.
 */

/** Records whose own status or error is about the thing they describe. */
const RECORDS: Record<string, Record<string, unknown>> = {
  "a span": {
    traceId: "t-1",
    spanId: "s-1",
    name: "execute_tool find_task",
    status: "Error",
    startedAt: "2026-12-01T10:00:00.000Z",
    durationMs: 207,
    errorType: "timeout",
    attributes: { "error.type": "timeout" },
  },
  "a run summary": {
    traceId: "t-1",
    status: "failed",
    startedAt: "2026-12-01T10:00:00.000Z",
    title: "Book a room",
    answer: null,
    runError: null,
    totals: { spanCount: 13, failedSpans: 5 },
    steps: [{ spanId: "s-1", kind: "tool", failed: true }],
  },
  "a sandbox run": {
    runId: "r-1",
    status: "failed",
    input: { message: "Hello" },
    output: null,
    error: { code: "run_failed", message: "The model refused the request." },
    toolCalls: [],
    durationMs: 619,
    createdAt: "2026-12-01T10:00:00.000Z",
  },
  "a sandbox version": {
    versionId: "v-1",
    name: "support-bot",
    status: "failed",
    reason: "Set a secret first.",
    timeoutSeconds: 180,
  },
  "an order": { id: "ord_1", status: "failed", total: 42, currency: "EUR", items: [{ sku: "a" }] },
  "a payment": { payment_id: "pay_1", status: "failed", error: "card_declined", amount: 1200 },
  "a small span": { id: "s-1", status: "error", message: "timeout" },
  "a small payment": { paymentId: "pay_1", status: "failed", reason: "card_declined" },
  "a job": { job: "nightly-export", state: "errored", error: "disk full", attempts: 3 },
  "a deployment": { name: "web", status: "ERROR", commit: "abc123", url: "https://example.test" },
  "a log entry with no status": { service: "api", error: "timeout", created_at: "2026-12-01" },
  "a run that timed out": {
    runId: "r-1",
    status: "timed_out",
    error: "60 s",
    startedAt: "2026-12-01",
  },
  "a call that says it worked": { ok: true, status: "failed", order: "ord_1" },
};

/** Results that say the call itself failed, as tools and tool frameworks word it. */
const REPORTS: Record<string, [Record<string, unknown>, string]> = {
  "a status alone": [{ status: "failed" }, "result"],
  "an error alone": [{ error: "not found" }, "result"],
  "an error with a code": [
    { error: { code: "rate_limited", message: "slow down" } },
    "result:rate_limited",
  ],
  "a status with a message": [{ status: "error", message: "No such city" }, "result"],
  "Google ADK's convention": [{ status: "error", error_message: "No weather data" }, "result"],
  "a status with an empty list": [{ status: "error", message: "boom", results: [] }, "result"],
  "a status around the data": [{ status: "error", data: { hint: "retry" } }, "result"],
  "a problem document": [
    { status: 404, error: "Not Found", path: "/v1/x", timestamp: "2026-12-01T10:00:00Z" },
    "result:http_404",
  ],
  "a command that ran in the call": [
    { status: "failed", exit_code: 1, stdout: "", stderr: "no such file" },
    "result",
  ],
  "an error beside the asked id": [
    { error: "order_not_found", order_id: "ord_1" },
    "result:order_not_found",
  ],
  "an error status with a message and the asked id": [
    { status: "error", message: "No such order", order_id: "ord_1" },
    "result",
  ],
  "an error status with a message and the asked city": [
    { status: "error", message: "City not found", city: "Atlantis" },
    "result",
  ],
  "an error status with a detail and the asked city": [
    { status: "error", detail: "not found", city: "Atlantis" },
    "result",
  ],
  "an error status with a reason and the asked city": [
    { status: "error", reason: "not found", city: "Atlantis" },
    "result",
  ],
  "a failed status with a message and the asked id": [
    { status: "failed", message: "No such order", order_id: "ord_1" },
    "result",
  ],
  "an error status with an error text and facts about it": [
    {
      status: "error",
      error: "unknown table",
      available_tables: ["a"],
      count: 0,
      metadata: { a: 1 },
    },
    "result",
  ],
  "a status in words that is not a failure word": [
    { error: "no such thing", status: "not_found", id: "A1" },
    "result",
  ],
  "a state that is a place": [{ error: "No forecast", city: "Austin", state: "TX" }, "result"],
  "a command with another word for its exit code": [
    { status: "failed", return_code: 1, stderr: "x" },
    "result",
  ],
  "an error with the asked dates": [
    { error: "No flights found", start_date: "2026-12-01", end_date: "2026-12-05" },
    "result",
  ],
  "an error with the asked times": [
    { error: "The room is booked", startTime: "10:00", endTime: "11:00" },
    "result",
  ],
  "an error with the time the call started": [
    { error: "Connection refused", started_at: "2026-12-01T10:00:00Z" },
    "result",
  ],
  "an error beside an empty answer": [{ error: "timeout", query: "rooms", results: [] }, "result"],
  "a record that says the call failed": [
    { success: false, id: "ord_1", status: "failed", total: 42 },
    "result",
  ],
};

/** Many SDKs set OK (1) on each call that throws nothing, so the span's status settles neither case. */
const STATUSES = { unset: 0, ok: 1 };

function callReturning(result: unknown, statusCode: number): DecodedSpan {
  return {
    traceId: "a".repeat(32),
    spanId: "1".repeat(16),
    parentSpanId: null,
    name: "execute_tool get_thing",
    kind: 1,
    startUnixMs: Date.UTC(2026, 11, 1),
    endUnixMs: Date.UTC(2026, 11, 1) + 250,
    attributes: {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": "get_thing",
      "gen_ai.tool.call.result": JSON.stringify(result),
    },
    events: [],
    statusCode,
    resourceAttributes: { "service.name": "shop-agent" },
    scopeName: null,
  };
}

for (const [status, code] of Object.entries(STATUSES)) {
  test(`a call that returns the record of a failed thing is not a failed call (span status ${status})`, () => {
    for (const [name, record] of Object.entries(RECORDS)) {
      const [row] = deriveToolInvocations([callReturning(record, code)]);
      assert.equal(row.type, "invoke_end", name);
      assert.equal("error_type" in row.payload, false, name);
    }
  });

  test(`a result that reports on the call itself is a failed call (span status ${status})`, () => {
    for (const [name, [report, type]] of Object.entries(REPORTS)) {
      const [row] = deriveToolInvocations([callReturning(report, code)]);
      assert.equal(row.type, "invoke_error", name);
      assert.equal(row.payload.error_type, type, name);
    }
  });
}

test("a record of a failed thing is still a failed call when its span has the error status", () => {
  const [row] = deriveToolInvocations([callReturning(RECORDS["an order"], 2)]);
  assert.equal(row.type, "invoke_error");
});

test("a result reads the same as an object and as JSON text", () => {
  for (const value of [
    ...Object.values(RECORDS),
    ...Object.values(REPORTS).map(([report]) => report),
  ])
    assert.equal(resultFailureOf(value), resultFailureOf(JSON.stringify(value)));
});
