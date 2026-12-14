import assert from "node:assert/strict";
import { test } from "node:test";
import { DrizzleQueryError } from "drizzle-orm";
import { messageWithoutQueryParams, withoutQueryParams } from "./query-error";

const SQL = "select d.day::text as day, count(*)::int as n from otel_spans where project_id = $1";
// A value no file path holds, so the stack frames cannot contain it.
const PARAM = "param-value-7f3c9e";

test("a failed query keeps its shape and loses its parameters", () => {
  const cause = new Error("canceling statement due to statement timeout");
  const error = new DrizzleQueryError(SQL, [PARAM, "2026-12-01"], cause);
  const reported = withoutQueryParams(error) as Error & { params?: unknown };

  assert.equal(reported.message, `Failed query: ${SQL}`);
  assert.equal(reported.cause, cause);
  assert.equal(reported.name, error.name);
  assert.ok(reported instanceof DrizzleQueryError);
  assert.equal(reported.params, undefined);
  assert.ok(!reported.stack?.includes(PARAM));
  assert.ok(reported.stack?.includes(`Failed query: ${SQL}`));
  // The original keeps the full text for the log.
  assert.ok(error.message.includes(PARAM));
});

test("two runs of one query with other parameters report one message", () => {
  const one = withoutQueryParams(new DrizzleQueryError(SQL, ["project-a"])) as Error;
  const two = withoutQueryParams(new DrizzleQueryError(SQL, ["project-b"])) as Error;
  assert.equal(one.message, two.message);
});

test("any other error is the same object", () => {
  const plain = new Error("Timeout error.");
  assert.equal(withoutQueryParams(plain), plain);
  assert.equal(withoutQueryParams("text"), "text");
  assert.equal(withoutQueryParams(undefined), undefined);
});

test("a message of a failed query loses its parameters; any other message stays", () => {
  assert.equal(
    messageWithoutQueryParams("Failed query: select 1 where id = $1\nparams: project-a"),
    "Failed query: select 1 where id = $1",
  );
  assert.equal(messageWithoutQueryParams("Timeout error."), "Timeout error.");
});
