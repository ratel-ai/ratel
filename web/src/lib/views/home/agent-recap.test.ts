import assert from "node:assert/strict";
import { test } from "node:test";
import { agentRecap } from "./agent-recap";

test("the recap says what waits, what the agent works on and what it finished, in that order", () => {
  assert.deepEqual(
    agentRecap({ waiting: 2, working: 1, done: 4, doneCapped: false }).map(
      ({ kind, count, label }) => [kind, count, label],
    ),
    [
      ["waiting", "2", "wait for you"],
      ["working", "1", "in progress"],
      ["done", "4", "done this week"],
    ],
  );
});

test("one card waits: the verb agrees", () => {
  assert.equal(
    agentRecap({ waiting: 1, working: 0, done: 0, doneCapped: false })[0]?.label,
    "waits for you",
  );
});

test("what is zero is left out, and with nothing at all there is no recap", () => {
  assert.deepEqual(
    agentRecap({ waiting: 0, working: 2, done: 0, doneCapped: false }).map(({ kind }) => kind),
    ["working"],
  );
  assert.deepEqual(agentRecap({ waiting: 0, working: 0, done: 0, doneCapped: false }), []);
});

test("a list of finished cards cut at its limit says at least", () => {
  assert.equal(agentRecap({ waiting: 0, working: 0, done: 5, doneCapped: true })[0]?.count, "5+");
});
