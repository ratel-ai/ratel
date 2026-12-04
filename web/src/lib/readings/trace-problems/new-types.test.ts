import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeProblems } from "./analyze";
import { errorAdvice, problemLabel, problemSummary } from "./copy";
import { detectEndedOnFailure } from "./detect-session";
import { errorClassOf, fingerprintError, suggestedToolOf } from "./fingerprint";
import { problemGroup } from "./groups";
import { TEST_T0, testSession } from "./testing";
import { resolveProblemThresholds } from "./thresholds";
import { buildTimelines } from "./timeline";

/**
 * Three failure types read from what the traces already hold: an account
 * that is not connected, an error that names the tool to use instead, and a
 * session whose last call failed.
 */

const HOUR = 3_600_000;
const T = { ...resolveProblemThresholds({}), minIssueSessions: 1 };

test("account not connected: a missing login or token is its own kind of error, under Tool related", () => {
  for (const message of [
    "No valid GitHub token available. Please connect your GitHub account.",
    "Please reconnect your Slack workspace",
    "Not authenticated",
    "Your session has expired, sign in again",
    "API key is missing",
    "Authentication required",
  ]) {
    assert.equal(errorClassOf(message), "not_connected", message);
  }
  // What only looks like it: something not found, a rule about the arguments, access the agent lacks.
  assert.equal(errorClassOf("Task not found"), "not_found");
  assert.notEqual(errorClassOf("No session found for id 31"), "not_connected");
  assert.equal(errorClassOf("validation_failed"), "validation");
  assert.equal(errorClassOf("Forbidden: you do not have permission"), "permission");

  const error = fingerprintError(
    "No valid GitHub token available. Please connect your GitHub account.",
  );
  assert.equal(problemLabel({ kind: "error_group", error }), "Account not connected");
  assert.equal(problemGroup({ kind: "error_group", error }), "tools");
  assert.match(errorAdvice(error), /^Have the user connect the account the message names/);
  // A burst of it is still an outage, and a retry run of it is still about the tool.
  assert.equal(problemLabel({ kind: "error_burst", error }), "Outage");
  assert.equal(problemGroup({ kind: "retry_while_failing", error }), "tools");
});

test("wrong tool for the job: the error names the tool to use, and the advice names it too", () => {
  const message =
    "This document has no downloadable file. It may be a text-only document — use get_document_content to read its text instead.";
  assert.equal(suggestedToolOf(message), "get_document_content");
  assert.equal(suggestedToolOf("Instead, call filter_tasks with a project id"), "filter_tasks");
  assert.equal(suggestedToolOf("Use `github.fetch_file` instead"), "github.fetch_file");
  // No tool is named: a plain word after "use" is not one.
  for (const plain of ["Use a shorter title instead", "Task not found", "validation_failed", null])
    assert.equal(suggestedToolOf(plain), null, String(plain));

  const error = fingerprintError(message);
  assert.equal(error.errorClass, "wrong_tool");
  assert.equal(error.suggestedTool, "get_document_content");
  assert.equal(error.noDetail, false);
  assert.equal(problemLabel({ kind: "error_group", error }), "Wrong tool for the job");
  assert.equal(problemGroup({ kind: "error_group", error }), "tools");
  assert.equal(
    errorAdvice(error),
    "Say in this tool's description when to use get_document_content, or have this tool do it itself: the agent only learns it from the error.",
  );
  // An issue stored without the tool's name still says what to change.
  assert.match(errorAdvice({ ...error, suggestedTool: undefined }), /when to use the other tool/);
});

test("session ended on a failure: the last step is a call that failed; a session that went on, or is still going, is not one", () => {
  const timelineOf = (builder: ReturnType<typeof testSession>) => buildTimelines(builder.rows)[0]!;
  const gaveUp = timelineOf(
    testSession("gave-up").call("get_order").call("issue_refund", { error: "validation_failed" }),
  );
  const [found] = detectEndedOnFailure(gaveUp);
  assert.ok(found);
  assert.deepEqual(
    [found.kind, found.subjectKey, found.calls, found.metrics.noDetail],
    ["ended_on_failure", "issue_refund", 1, 1],
  );
  assert.deepEqual(found.eventIds, [gaveUp.calls[1]!.eventId]);

  // It went on after the failure, it ended on a search, or it never failed.
  assert.deepEqual(
    detectEndedOnFailure(
      timelineOf(
        testSession("went-on").call("issue_refund", { error: "validation_failed" }).call("reply"),
      ),
    ),
    [],
  );
  assert.deepEqual(
    detectEndedOnFailure(
      timelineOf(
        testSession("searched").call("issue_refund", { error: "validation_failed" }).search(),
      ),
    ),
    [],
  );
  assert.deepEqual(detectEndedOnFailure(timelineOf(testSession("clean").call("reply"))), []);
  // Too recent to say it is over.
  assert.deepEqual(detectEndedOnFailure(gaveUp, gaveUp.calls[1]!.at - 1), []);
});

test("sessions that ended on one tool's failure add up to one issue; the window's newest session is left out", () => {
  const ended = Array.from({ length: 3 }, (_, i) =>
    testSession(`ended-${i}`, TEST_T0 + i * HOUR)
      .call("get_order")
      .call("issue_refund", { error: "Refund window has passed" }),
  );
  // The newest session of the window: it may still be going.
  const recent = testSession("recent", TEST_T0 + 10 * HOUR).call("issue_refund", {
    error: "Refund window has passed",
  });
  const { problems } = analyzeProblems(
    [...ended, recent].flatMap((session) => session.rows),
    { thresholds: T, windowMs: 24 * HOUR },
  );
  const issue = problems.find((problem) => problem.kind === "ended_on_failure");
  assert.ok(issue);
  assert.deepEqual(
    [issue.id, issue.sessions, issue.calls],
    ["ended_on_failure:issue_refund", 3, 3],
  );
  assert.equal(problemGroup(issue), "errors");
  assert.equal(problemSummary(issue), "3 sessions ended on a failed call of issue_refund.");
  assert.equal(problemLabel(issue), "Stopped on an error");
  // The failures themselves are still the error's: four of them, in four sessions.
  assert.equal(problems.find((problem) => problem.kind === "error_group")!.calls, 4);
});
