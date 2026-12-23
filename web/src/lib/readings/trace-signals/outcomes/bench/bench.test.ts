import assert from "node:assert/strict";
import { test } from "node:test";
import { planSiteCopilot } from "@/lib/console/seed/site-copilot-plan";
import { FOLLOW_UP_CASES } from "@/lib/readings/trace-signals/outcomes/bench/follow-ups";
import { REPLY_CASES } from "@/lib/readings/trace-signals/outcomes/bench/replies";
import { mayFail, scoreRule } from "@/lib/readings/trace-signals/outcomes/bench/score";
import { labelledTurns } from "@/lib/readings/trace-signals/outcomes/bench/site-copilot";

/**
 * The labelled cases every task rule is scored on: the generator's truth and
 * the hand-written cases, apart, because the generator has few reply
 * templates and a rule can learn them by heart.
 */

const TURNS = labelledTurns(planSiteCopilot({ turns: 1500 }).conversations);

test("the scorer counts caught, missed and wrongly hit, and names them", () => {
  const cases = [
    { id: "a", bad: true, hit: true },
    { id: "b", bad: true, hit: false },
    { id: "c", bad: false, hit: true },
    { id: "d", bad: false, hit: false },
  ];
  const score = scoreRule(
    cases,
    (one) => one.bad,
    (one) => one.hit,
  );
  assert.deepEqual(score, {
    cases: 4,
    positives: 2,
    caught: 1,
    wronglyHit: 1,
    precision: 0.5,
    missed: ["b"],
    wrong: ["c"],
  });
  assert.equal(mayFail(score), false);
  const silent = scoreRule(
    cases,
    (one) => one.bad,
    () => false,
  );
  assert.equal(silent.precision, null);
  assert.equal(mayFail(silent), false);
});

test("a rule may fail a task from 19 right in 20 on", () => {
  const cases = Array.from({ length: 20 }, (_, i) => ({ id: String(i), bad: i > 0 }));
  const all = scoreRule(
    cases,
    (one) => one.bad,
    () => true,
  );
  assert.equal(mayFail(all), true);
  assert.equal(
    mayFail(
      scoreRule(
        cases.slice(0, 19),
        (one) => one.bad,
        () => true,
      ),
    ),
    false,
  );
});

test("the hand-written cases: enough of them, half or more good, look-alikes among the pairs", () => {
  assert.ok(REPLY_CASES.length >= 60, `${REPLY_CASES.length} replies`);
  const good = REPLY_CASES.filter((one) => !one.notDone).length;
  assert.ok(good * 2 >= REPLY_CASES.length, `${good} good of ${REPLY_CASES.length}`);
  assert.ok(FOLLOW_UP_CASES.length >= 30, `${FOLLOW_UP_CASES.length} pairs`);
  assert.ok(FOLLOW_UP_CASES.filter((one) => !one.sameTask).length >= 15);
  for (const list of [REPLY_CASES, FOLLOW_UP_CASES])
    assert.equal(new Set(list.map((one) => one.id)).size, list.length);
});

test("the generator's truth, with its two known flaws corrected", () => {
  assert.equal(TURNS.length, 1500);
  const flawed = TURNS.filter((turn) => turn.kind === "rfi_draft" && turn.outcome === "failed");
  assert.deepEqual(
    flawed.map((turn) => turn.id),
    ["conv_897fb1b130091c690ff0e763#2", "conv_834e8ef0677fdc64ee1084ad#1"],
  );
  const estimates = ["conv_da996a4464ceb3f5e5302ff2#0", "conv_ddd7bef0e4ed8c80240b6157#0"];
  for (const id of estimates) {
    const turn = TURNS.find((one) => one.id === id);
    assert.equal(turn?.wrong, true);
    assert.equal(turn?.good, false);
  }
  assert.equal(TURNS.filter((turn) => turn.wrong).length, 46);
  assert.equal(TURNS.filter((turn) => turn.sameTask).length, 85);
});
