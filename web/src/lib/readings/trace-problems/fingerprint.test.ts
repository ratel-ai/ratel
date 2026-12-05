import assert from "node:assert/strict";
import { test } from "node:test";
import { errorClassOf, errorTemplate, fingerprintError, isBareCode } from "./fingerprint";

const keyOf = (message: string) => fingerprintError(message).key;

test("messages that differ only in what they name share a fingerprint", () => {
  const same = (a: string, b: string) => assert.equal(keyOf(a), keyOf(b), `${a} / ${b}`);
  // An id.
  same("Order ORD-48213 not found", "Order ORD-10007 not found");
  same(
    "Task 3f2b8c1e-9a4d-4c7b-8e21-0d5f6a7b8c9d not found",
    "Task 0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d not found",
  );
  same(
    "Commit 9f8e7d6c5b4a39281706 is not on the branch",
    "Commit 00112233445566778899aabb is not on the branch",
  );
  // A number, with or without a unit.
  same(
    "Description must be 10000 characters or less",
    "Description must be 500 characters or less",
  );
  same("Request timed out after 30s", "Request timed out after 45s");
  same("Upload of 12.5MB rejected, the cap is 10MB", "Upload of 48MB rejected, the cap is 10MB");
  same("Row 12 of 40 failed with status 500", "Row 7 of 9 failed with status 500");
  same(
    "Snapshot from 2026-10-13T10:00:00Z is stale",
    "Snapshot from 2026-09-01T23:59:12Z is stale",
  );
  // A quoted value.
  same(
    'No teammate matched "ana@example.com" in this workspace.',
    'No teammate matched "Dr. Li" in this workspace.',
  );
  same("Unknown field 'colour' on task", "Unknown field 'assignee_name' on task");
  // An address.
  same(
    "Could not reach https://api.example.com/v1/orders/7 from the worker",
    "Could not reach http://10.0.0.8:8080/health from the worker",
  );
  same(
    "No account for ana@example.com in this workspace",
    "No account for li.wei@example.org in this workspace",
  );
  // Trailing advice, and a list that changes from call to call.
  same(
    "GitHub PR not found. Check the URL and ensure you have access.",
    "GitHub PR not found. Check https://github.com/acme/app/pull/12 instead.",
  );
  same(
    "Invalid statusKey or statusId — status not available in the destination project. Available: Backlog (1MR3ZZDE; set:1MR3YfrC), To Do (1MR3h8S2)",
    "Invalid statusKey or statusId — status not available in the destination project. Available: Done (1MgiUBuO; workspace:1Mgi4nWs)",
  );
  // Case and spacing.
  same("Task not found", "  task   NOT found\n");
});

test("different causes and different status codes keep different fingerprints", () => {
  const messages = [
    "Task not found",
    "Project not found",
    "validation_failed",
    "operation_failed",
    "Internal server error",
    "500 Internal Server Error",
    "404 Not Found",
    "503 Service Unavailable",
    "Request failed with status code 502",
    "Request failed with status code 429",
    "HTTP 401",
    "HTTP 403",
  ];
  assert.equal(new Set(messages.map(keyOf)).size, messages.length);
});

test("the template keeps the words and drops the values", () => {
  assert.equal(errorTemplate("Order ORD-48213 not found"), "Order <id> not found");
  assert.equal(
    errorTemplate('Field "priority" must be one of low, normal, high'),
    'Field "<value>" must be one of low, normal, high',
  );
  assert.equal(
    errorTemplate("503 Service Unavailable: order-service did not answer"),
    "503 Service Unavailable: order-service did not answer",
  );
  assert.equal(
    errorTemplate("Row 12 of 40 failed with status 500"),
    "Row <n> of <n> failed with status 500",
  );
  assert.equal(
    errorTemplate("A subtask's project is inherited from its parent task."),
    "A subtask's project is inherited from its parent task",
  );
  assert.equal(
    errorTemplate("  Rate limit\n exceeded, retry in 30 seconds "),
    "Rate limit exceeded, retry in <n> seconds",
  );
  assert.equal(errorTemplate("Request timed out after 30s"), "Request timed out after <n>s");
  // A first sentence too short to stand alone keeps the next one.
  assert.equal(
    errorTemplate("Not found. The task was deleted."),
    "Not found. The task was deleted",
  );
  assert.ok(errorTemplate("x".repeat(400)).length <= 160);
});

test("a bare code has no detail, a sentence has", () => {
  for (const code of [
    "validation_failed",
    "operation_failed",
    "ECONNRESET",
    "error",
    "Forbidden",
    "tool.invalid-arguments",
    "RATE_LIMIT:EXCEEDED",
    "500",
    "",
    "  ",
  ]) {
    assert.ok(isBareCode(code), code);
  }
  for (const text of [
    "Task not found",
    "Internal server error",
    "Description must be 10000 characters or less",
    "404 Not Found",
    `a_very_long_token_${"x".repeat(40)}`,
  ]) {
    assert.ok(!isBareCode(text), text);
  }
  assert.equal(fingerprintError("validation_failed").noDetail, true);
  assert.equal(fingerprintError("Task not found").noDetail, false);
  assert.deepEqual(fingerprintError(null), {
    key: "none",
    template: "No message",
    errorClass: "other",
    noDetail: true,
  });
  assert.deepEqual(fingerprintError("  "), fingerprintError(undefined));
});

test("the class is read from the words, from a code as words, and from a status code", () => {
  const cases: [string, string][] = [
    ["validation_failed", "validation"],
    ['Field "priority" must be one of low, normal, high', "validation"],
    ["Task not found", "not_found"],
    ["404 Not Found", "not_found"],
    ["Internal server error", "server"],
    ["503 Service Unavailable: order-service did not answer", "server"],
    ["Request timed out after 30s", "timeout"],
    ["504 Gateway Time-out", "timeout"],
    ["ETIMEDOUT", "timeout"],
    ["429 Too Many Requests", "rate_limit"],
    ["rate_limit_exceeded", "rate_limit"],
    ["Request failed with status code 429", "rate_limit"],
    ["403 Forbidden", "permission"],
    ["HTTP 401", "permission"],
    ["You are not allowed to edit this project", "permission"],
    ["Description must be 10000 characters or less", "limit"],
    ["Request failed with status code 413", "limit"],
    ["Attachment is too large", "limit"],
    ["operation_failed", "other"],
    ["Only Harbor-authored articles can be updated", "other"],
    // A number that is not a status code names nothing.
    ["Order 403 was archived", "other"],
  ];
  for (const [message, expected] of cases) assert.equal(errorClassOf(message), expected, message);
});

test("a tool that is not there, not registered or turned off is its own class, apart from a record not found", () => {
  for (const message of [
    "Unknown tool: get_task",
    "Tool 'get_task' not found",
    "no such tool get_customer",
    "Function lookup_order is not registered",
    "The tool export_pdf is disabled for this workspace",
    "Unsupported operation: archive",
  ]) {
    assert.equal(errorClassOf(message), "tool_unavailable", message);
  }
  for (const [message, errorClass] of [
    ["Task not found", "not_found"],
    ["operation_failed", "other"],
    ["Order ORD-48213 not found", "not_found"],
    ["403 Forbidden", "permission"],
  ] as const) {
    assert.equal(errorClassOf(message), errorClass, message);
  }
});
