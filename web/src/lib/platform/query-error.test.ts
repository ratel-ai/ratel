import assert from "node:assert/strict";
import { test } from "node:test";
import { DrizzleQueryError } from "drizzle-orm";
import { messageWithoutQueryParams, withoutQueryParams } from "./query-error";

const SQL = "select d.day::text as day, count(*)::int as n from otel_spans where project_id = $1";
// A value no file path holds, so the stack frames cannot contain it.
const PARAM = "param-value-7f3c9e";

function withCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

function reportedMessage(cause?: unknown): string {
  return (withoutQueryParams(new DrizzleQueryError(SQL, [PARAM], cause as Error)) as Error).message;
}

test("a failed query keeps its shape and loses its parameters", () => {
  const cause = withCode("canceling statement due to statement timeout", "57014");
  const error = new DrizzleQueryError(SQL, [PARAM, "2026-12-01"], cause);
  const reported = withoutQueryParams(error) as Error & { params?: unknown };

  assert.equal(reported.message, `Failed query (57014 query canceled): ${SQL}`);
  assert.equal(reported.cause, cause);
  assert.equal(reported.name, error.name);
  assert.ok(reported instanceof DrizzleQueryError);
  assert.equal(reported.params, undefined);
  assert.ok(!reported.stack?.includes(PARAM));
  assert.ok(reported.stack?.includes(`Failed query (57014 query canceled): ${SQL}`));
  // The original keeps the full text for the log.
  assert.ok(error.message.includes(PARAM));
});

test("two runs of one query with other parameters report one message", () => {
  const one = withoutQueryParams(new DrizzleQueryError(SQL, ["project-a"])) as Error;
  const two = withoutQueryParams(new DrizzleQueryError(SQL, ["project-b"])) as Error;
  assert.equal(one.message, two.message);
});

test("the reason names the driver error before the SQL, so a cut title still shows it", () => {
  assert.equal(
    reportedMessage(new Error("timeout exceeded when trying to connect")),
    `Failed query (timeout exceeded when trying to connect): ${SQL}`,
  );
  assert.equal(
    reportedMessage(new Error("Connection terminated unexpectedly")),
    `Failed query (Connection terminated unexpectedly): ${SQL}`,
  );
  assert.equal(
    reportedMessage(new Error("Query read timeout")),
    `Failed query (Query read timeout): ${SQL}`,
  );
  assert.equal(
    reportedMessage(withCode('relation "project_model_prices" does not exist', "42P01")),
    `Failed query (42P01 undefined table): ${SQL}`,
  );
  assert.equal(
    reportedMessage(withCode("read ECONNRESET", "ECONNRESET")),
    `Failed query (ECONNRESET): ${SQL}`,
  );
});

test("the reason never holds text of the driver message that can carry a value", () => {
  const message = reportedMessage(
    withCode(`invalid input syntax for type uuid: "${PARAM}"`, "22P02"),
  );
  assert.equal(message, `Failed query (22P02): ${SQL}`);
  assert.equal(reportedMessage(new Error(`bad ${PARAM}`)), `Failed query: ${SQL}`);
  assert.equal(reportedMessage(withCode("x", `code ${PARAM}`)), `Failed query: ${SQL}`);
});

test("a failed query with no cause keeps the plain message", () => {
  assert.equal(reportedMessage(), `Failed query: ${SQL}`);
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
