import assert from "node:assert/strict";
import { test } from "node:test";
import { planSiteCopilot } from "@/lib/console/seed/site-copilot-plan";
import {
  FOLLOW_UP_CASES,
  type FollowUpCase,
} from "@/lib/readings/trace-signals/outcomes/bench/follow-ups";
import { scoreLine, scoreRule } from "@/lib/readings/trace-signals/outcomes/bench/score";
import { labelledTurns } from "@/lib/readings/trace-signals/outcomes/bench/site-copilot";
import {
  type FollowUpTurn,
  followUpOf,
  followUps,
} from "@/lib/readings/trace-signals/outcomes/follow-ups";
import { segmentTasks, type TaskTurn } from "@/lib/readings/trace-signals/outcomes/tasks";

const MINUTE = 60_000;
const at = (minutes: number) => new Date(Date.parse("2026-09-01T09:00:00Z") + minutes * MINUTE);

const turn = (
  i: number,
  message: string | null,
  over: Partial<FollowUpTurn> = {},
): FollowUpTurn => ({
  turnId: `t${i}`,
  sessionId: "s",
  startedAt: at(i),
  endedAt: at(i + 0.5),
  message,
  afterPause: false,
  searches: 0,
  ...over,
});

/** Whether the fold joins the second message of a pair to the first. */
function joins(one: FollowUpCase): boolean {
  const follow = followUps([turn(0, one.before), turn(1, one.next)]);
  const row = (i: number, ok: boolean): TaskTurn => ({
    turnId: `t${i}`,
    startedAt: at(i),
    endedAt: at(i),
    okCalls: ok ? 1 : 0,
    failedCalls: ok ? 0 : 1,
    streaks: ok ? 0 : 1,
    unmetSearches: 0,
    result: ok ? "completed" : "failed",
    followUp: follow.get(`t${i}`) ?? null,
  });
  return segmentTasks([row(0, one.beforeWorked), row(1, true)]).length === 1;
}

test("the hand-written pairs: no new request is joined to the task before it", () => {
  const score = scoreRule(FOLLOW_UP_CASES, (one) => one.sameTask, joins);
  const line = scoreLine("follow-ups, hand-written", score);
  assert.deepEqual(score.wrong, [], line);
  assert.ok(score.caught >= 20, line);
});

test("Site Copilot: every retry, repeat and correction is read, and nothing else", () => {
  const turns = labelledTurns(planSiteCopilot({ turns: 1500 }).conversations);
  const follow = followUps(
    turns.map((one) => turn(one.index, one.ask, { turnId: one.id, sessionId: one.sessionId })),
  );
  const byId = new Map(turns.map((one) => [one.id, one]));
  const score = scoreRule(
    turns,
    (one) => one.sameTask,
    (one) => {
      const kind = follow.get(one.id);
      const before = byId.get(`${one.sessionId}#${one.index - 1}`);
      const answered = before?.outcome === "answered" || before?.outcome === "closing";
      return kind === "objection" || (kind !== undefined && !answered);
    },
  );
  assert.deepEqual([score.missed, score.wrong], [[], []], scoreLine("follow-ups", score));
});

test("conv_e1e47d1917bbe00cc90cd905: 'Try again?' goes on with the RFI question before it", () => {
  const { turns } = planSiteCopilot({ turns: 1500 }).conversations.find(
    (one) => one.id === "conv_e1e47d1917bbe00cc90cd905",
  )!;
  const follow = followUps(turns.map((one, i) => turn(i, one.ask)));
  assert.match(turns[2]!.ask, /^Any update on RFI-064/);
  assert.deepEqual(
    [...follow.entries()],
    [
      ["t1", "repeat"],
      ["t3", "retry"],
    ],
  );
});

test("a repeat keeps every number, id and word; filler and order may change", () => {
  const ask = "PO-26-1158 delivery status?";
  assert.equal(followUpOf([ask], "po-26-1158 delivery status please"), "repeat");
  assert.equal(followUpOf([ask], "PO-26-1325 delivery status?"), null);
  assert.equal(followUpOf(["yes"], "yes"), null);
  assert.equal(followUpOf(["Wo ist mein Paket?"], "Wo ist mein Paket"), "repeat");
});

test("a repeat is compared with the whole task, and only for a while", () => {
  const ask = "Where is parcel 55102?";
  const chain = followUps([turn(0, ask), turn(1, "Try again?"), turn(2, ask), turn(3, "Hours?")]);
  assert.deepEqual(
    [...chain.entries()],
    [
      ["t1", "retry"],
      ["t2", "repeat"],
    ],
  );
  assert.equal(followUps([turn(0, ask), turn(45, ask)]).size, 0);
});

test("a pause joins work that went on with no message and no search", () => {
  const paused = { afterPause: true };
  assert.deepEqual([...followUps([turn(0, null), turn(3, null, paused)]).values()], ["pause"]);
  assert.equal(followUps([turn(0, null), turn(3, null)]).size, 0);
  assert.equal(followUps([turn(0, null), turn(3, null, { ...paused, searches: 1 })]).size, 0);
  assert.equal(followUps([turn(0, null), turn(3, "Next one", paused)]).size, 0);
});
