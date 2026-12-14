import assert from "node:assert/strict";
import { test } from "node:test";
import { isTransientError } from "./transient-error";

/** A Drizzle query error: the driver's error is its `cause`. */
function failedQuery(cause: unknown): Error {
  return new Error("Failed query: select 1\nparams: ", { cause });
}

function withCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

test("short-lived connection failures are transient, also inside a failed query", () => {
  for (const error of [
    new Error("Timeout error."),
    new Error("Connection terminated due to connection timeout"),
    new Error("Connection terminated unexpectedly"),
    new Error("timeout exceeded when trying to connect"),
    withCode("read ECONNRESET", "ECONNRESET"),
    withCode("connect ETIMEDOUT 10.0.0.1:5432", "ETIMEDOUT"),
    withCode("connect ECONNREFUSED 10.0.0.1:5432", "ECONNREFUSED"),
  ]) {
    assert.equal(isTransientError(error), true, error.message);
    assert.equal(isTransientError(failedQuery(error)), true, `wrapped: ${error.message}`);
  }
});

test("a slow query, a bad query and anything else are not transient", () => {
  const statementTimeout = withCode("canceling statement due to statement timeout", "57014");
  assert.equal(isTransientError(failedQuery(statementTimeout)), false);
  assert.equal(
    isTransientError(failedQuery(withCode('relation "x" does not exist', "42P01"))),
    false,
  );
  assert.equal(isTransientError(new Error("The sandbox service failed (status 502).")), false);
  assert.equal(isTransientError("Timeout error."), false);
  assert.equal(isTransientError(undefined), false);
});

test("a cause chain that loops ends", () => {
  const a: Error & { cause?: unknown } = new Error("a");
  const b = new Error("b", { cause: a });
  a.cause = b;
  assert.equal(isTransientError(a), false);
});
