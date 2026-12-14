import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PROBLEM_GROUP_LABELS,
  PROBLEM_GROUP_MEANING,
  PROBLEM_GROUPS,
  problemAlso,
  problemGroup,
} from "./groups";
import { type ErrorClass, type ErrorFingerprint, PROBLEM_KINDS } from "./types";

const error = (errorClass: ErrorClass): ErrorFingerprint => ({
  key: "k",
  template: "t",
  errorClass,
  noDetail: false,
});

test("every kind has one group, and an error goes by what failed", () => {
  for (const kind of PROBLEM_KINDS)
    assert.ok(PROBLEM_GROUPS.includes(problemGroup({ kind })), kind);
  assert.equal(problemGroup({ kind: "error_group", error: error("validation") }), "errors");
  assert.equal(problemGroup({ kind: "error_group", error: error("not_found") }), "errors");
  assert.equal(problemGroup({ kind: "error_group" }), "errors");
  for (const errorClass of ["server", "timeout", "rate_limit"] as const)
    assert.equal(
      problemGroup({ kind: "error_group", error: error(errorClass) }),
      "outages",
      errorClass,
    );
  assert.equal(
    problemGroup({ kind: "error_burst", error: error("validation") }),
    "outages",
    "several sessions at once is an outage whatever the message",
  );
  // The tool itself: missing, turned off, or not the agent's to use.
  for (const errorClass of ["tool_unavailable", "permission"] as const) {
    assert.equal(
      problemGroup({ kind: "error_group", error: error(errorClass) }),
      "tools",
      errorClass,
    );
    assert.equal(
      problemGroup({ kind: "retry_while_failing", error: error(errorClass) }),
      "tools",
      errorClass,
    );
  }
  assert.equal(
    problemGroup({ kind: "retry_while_failing", error: error("validation") }),
    "confusion",
    "trying again what keeps failing is the agent stuck",
  );
  assert.deepEqual(
    Object.fromEntries(
      (
        [
          "retry_while_failing",
          "slow_call",
          "large_arguments",
          "repeated_call",
          "call_circle",
          "search_run",
          "guessed_tool",
        ] as const
      ).map((kind) => [kind, problemGroup({ kind })]),
    ),
    {
      retry_while_failing: "confusion",
      slow_call: "latency",
      large_arguments: "cost",
      repeated_call: "repeated_work",
      call_circle: "confusion",
      search_run: "tools",
      guessed_tool: "tools",
    },
  );
});

test("an issue also names the groups it touches, never its own", () => {
  assert.deepEqual(problemAlso({ kind: "retry_while_failing" }), ["errors", "latency"]);
  assert.deepEqual(problemAlso({ kind: "repeated_call" }), ["cost"]);
  assert.deepEqual(problemAlso({ kind: "large_arguments" }), ["latency"]);
  for (const kind of PROBLEM_KINDS)
    assert.ok(!problemAlso({ kind }).includes(problemGroup({ kind })), kind);
});

test("each group has a label and a fix in plain words", () => {
  for (const group of PROBLEM_GROUPS) {
    assert.ok(PROBLEM_GROUP_LABELS[group].length > 0);
    assert.doesNotMatch(PROBLEM_GROUP_MEANING[group], /—/);
  }
});
