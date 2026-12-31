import assert from "node:assert/strict";
import { test } from "node:test";
import {
  hasErrorDetail,
  NO_ERROR_DETAIL_TEXT,
  spanErrorDetail,
  withoutErrorText,
} from "./error-detail";

const EXCEPTION = {
  name: "exception",
  timeUnixMs: 10,
  attributes: {
    "exception.type": "AI_APICallError",
    "exception.message": "Service unavailable",
    "exception.stacktrace": "Error: 503\n    at call",
  },
};

test("a span that did not fail has no error detail", () => {
  assert.equal(spanErrorDetail({ statusCode: 1, attributes: {} }), null);
  assert.equal(spanErrorDetail({ statusCode: 0, attributes: {}, events: [EXCEPTION] }), null);
});

test("error.type, status message and exception event combine with the planned precedence", () => {
  const fromException = spanErrorDetail({
    statusCode: 2,
    statusMessage: "Provider returned 503",
    attributes: {},
    events: [EXCEPTION],
  });
  assert.deepEqual(fromException, {
    type: "AI_APICallError",
    message: "Provider returned 503",
    stacktrace: "Error: 503\n    at call",
  });
  assert.equal(hasErrorDetail(fromException), true);

  const fromAttributes = spanErrorDetail({
    statusCode: 2,
    statusMessage: "Provider returned 503",
    attributes: { "error.type": "timeout", "error.message": "The call timed out" },
    events: [EXCEPTION],
  });
  assert.deepEqual(fromAttributes, {
    type: "timeout",
    message: "The call timed out",
    stacktrace: "Error: 503\n    at call",
  });

  const exceptionMessage = spanErrorDetail({
    statusCode: 2,
    attributes: {},
    events: [EXCEPTION],
  });
  assert.equal(exceptionMessage?.message, "Service unavailable");
});

test("a failed span with only error.type has a type and no message", () => {
  const detail = spanErrorDetail({
    statusCode: 2,
    attributes: { "error.type": "upstream_timeout" },
  });
  assert.deepEqual(detail, { type: "upstream_timeout", message: null, stacktrace: null });
  assert.equal(hasErrorDetail(detail), true);
});

test("a failed span with no exported detail has all fields null and says so", () => {
  const detail = spanErrorDetail({ statusCode: 2, attributes: {}, statusMessage: "  " });
  assert.deepEqual(detail, { type: null, message: null, stacktrace: null });
  assert.equal(hasErrorDetail(detail), false);
  assert.equal(NO_ERROR_DETAIL_TEXT, "No error detail is stored for this step");
});

test("exception attributes on the span itself are a fallback", () => {
  const detail = spanErrorDetail({
    statusCode: 2,
    attributes: {
      "exception.type": "Boom",
      "exception.message": "went wrong",
      "exception.stacktrace": "at x",
    },
  });
  assert.deepEqual(detail, { type: "Boom", message: "went wrong", stacktrace: "at x" });
});

test("without content access the type stays, and the message and stack trace are marked withheld", () => {
  const detail = spanErrorDetail({
    statusCode: 2,
    statusMessage: "Provider returned 503",
    attributes: {},
    events: [EXCEPTION],
  });
  assert.deepEqual(withoutErrorText(detail), {
    type: "AI_APICallError",
    message: null,
    stacktrace: null,
    withheld: true,
  });
  const onlyType = spanErrorDetail({ statusCode: 2, attributes: { "error.type": "timeout" } });
  assert.deepEqual(withoutErrorText(onlyType), onlyType, "nothing was withheld");
  assert.equal(withoutErrorText(null), null);
});
