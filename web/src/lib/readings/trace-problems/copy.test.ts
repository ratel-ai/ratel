import assert from "node:assert/strict";
import { test } from "node:test";
import {
  afterErrorParts,
  ERROR_CLASS_MEANING,
  errorExplanation,
  issueAfterError,
  issueErrorReading,
} from "./copy";
import { fingerprintError } from "./fingerprint";

const bare = fingerprintError("validation_failed");
const worded = fingerprintError("Task 4f2a not found");

test("an error with a message says what kind it is; a bare code says what its timing shows", () => {
  assert.equal(
    errorExplanation({ error: worded, count: 9, fastRejected: 9 }),
    ERROR_CLASS_MEANING.not_found,
  );
  assert.equal(
    errorExplanation({ error: bare, count: 4, fastRejected: 4 }),
    "No reason given. All rejected at once, before any work: the arguments were wrong.",
  );
  assert.equal(
    errorExplanation({ error: bare, count: 186, fastRejected: 150 }),
    "No reason given. 150 of 186 rejected at once, before any work: the arguments were wrong.",
  );
  assert.match(
    errorExplanation({ error: bare, count: 10, fastRejected: 2 }),
    /The tool was working when it failed/,
  );
  // An issue stored before the timing was counted says only what is known.
  assert.equal(errorExplanation({ error: bare, count: 10 }), "No reason given with the error.");
  for (const meaning of Object.values(ERROR_CLASS_MEANING)) assert.doesNotMatch(meaning, /—/);
});

test("what the agent did next leaves out the ways it never went", () => {
  assert.deepEqual(afterErrorParts({ recovered: 3, failedAgain: 0, movedOn: 2, endedSession: 0 }), [
    { label: "Tried again and it worked", count: 3 },
    { label: "Went on to other tools", count: 2 },
  ]);
  assert.deepEqual(
    afterErrorParts({ recovered: 0, failedAgain: 0, movedOn: 0, endedSession: 0 }),
    [],
  );
});

test("an issue reads its error from its metrics; a burst does not borrow the error's timing", () => {
  const metrics = { recovered: 2, endedSession: 1, failedAgain: 1, movedOn: 2, fastRejected: 5 };
  assert.deepEqual(issueErrorReading({ kind: "error_group", error: bare, calls: 6, metrics }), {
    error: bare,
    count: 6,
    fastRejected: 5,
  });
  assert.deepEqual(issueErrorReading({ kind: "error_burst", error: bare, calls: 3, metrics }), {
    error: bare,
    count: 3,
  });
  assert.equal(issueErrorReading({ kind: "slow_call", calls: 3, metrics: {} }), null);
  assert.deepEqual(issueAfterError({ kind: "error_group", metrics }), {
    recovered: 2,
    failedAgain: 1,
    movedOn: 2,
    endedSession: 1,
  });
  assert.equal(
    issueAfterError({ kind: "error_group", metrics: { recovered: 2, endedSession: 1 } }),
    null,
    "stored before the counts existed",
  );
  assert.equal(issueAfterError({ kind: "error_burst", metrics }), null);
});
