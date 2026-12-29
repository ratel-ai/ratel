import assert from "node:assert/strict";
import { test } from "node:test";
import { planSiteCopilot } from "@/lib/console/seed/site-copilot-plan";
import {
  BLIND_REPLY_CASES,
  NEGATIVE_REPLY_CASES,
} from "@/lib/readings/trace-signals/outcomes/bench/blind-replies";
import { REPLY_CASES } from "@/lib/readings/trace-signals/outcomes/bench/replies";
import { mayFail, scoreLine, scoreRule } from "@/lib/readings/trace-signals/outcomes/bench/score";
import { labelledTurns } from "@/lib/readings/trace-signals/outcomes/bench/site-copilot";
import { readEndings } from "@/lib/readings/trace-signals/outcomes/endings";
import { couldNotDo } from "@/lib/readings/trace-signals/outcomes/endings/could-not-do";
import { turnResult } from "@/lib/readings/trace-signals/outcomes/fusion";
import { NO_ANSWERS } from "@/lib/readings/trace-signals/outcomes/questions";
import {
  missingAbilityOf,
  opensWithRefusal,
  readRefusal,
} from "@/lib/readings/trace-signals/outcomes/refusal-reading";
import {
  type TaskOutcome,
  type TaskTurn,
  taskOutcome,
} from "@/lib/readings/trace-signals/outcomes/tasks";

const ASK = "Book a table for Friday.";

test("an act the agent cannot do is `cannot`, with a hand-off or a reason after it", () => {
  for (const reply of [
    "I can\u2019t book tables.",
    "I'm sorry, but I can't book tables. Please call the restaurant.",
    "Unfortunately, I'm not able to do that: there's no booking tool connected.",
    "Booking tables isn't something I can do yet. The front desk handles it.",
    "Booking tables isn't connected here yet. The request needs to go through the portal.",
    "I don't have a tool for booking tables.",
  ])
    assert.equal(readRefusal(reply, ASK), "cannot", reply);
});

test("what was not found, seen or reached is `no_data` whatever the ask, never `cannot`", () => {
  const data = [
    "I couldn't find the booking page.",
    "I can't find a table plan.",
    "I can't see the calendar.",
    "I can't show you the plan.",
    "I couldn't reach the restaurant.",
    "I can't confirm the opening hours.",
    "I don't have the opening data for this place.",
    "I don't have a tool to look that up.",
    "There's no menu on file for this place, so I can't say what they serve.",
    "Actually, I don't have the menu book for this place, so I can't confirm.",
    // A try that failed says less than "I can't".
    "I couldn't book the table.",
  ];
  for (const reply of data) assert.equal(readRefusal(reply, ASK), "no_data", reply);
  for (const ask of ["Find a free table.", "Which places have no menu?", "Remove Ana."])
    for (const reply of data) assert.notEqual(readRefusal(reply, ask), "cannot", `${ask} ${reply}`);
});

test("a reply that gives something, answers with a no, or refuses by choice is left", () => {
  for (const reply of [
    "The table is booked. I can't add a note to it.",
    "I can't book it online, so I called ahead and left your name.",
    "I can't change the booking myself. The new time has been sent to you, please check.",
    "I can't confirm the terrace, but the table is yours at 7.",
    "I can't open the calendar. Here is what the page says: open from 5.",
    "I can't see any free tables on Friday.",
    "I couldn't find any free tables on Friday.",
    "I can't recommend that place.",
    "I won't book it twice: it is already done.",
    "I don't have a preference.",
    "You can't book on the free plan.",
    "",
  ])
    assert.equal(readRefusal(reply, ASK), null, reply);
});

test("the ask decides: limits, a no to a question, a how-to and a text to write are answers; an unknown ask is left", () => {
  const refusal = "I can't cancel plans. You can do it under Billing.";
  assert.equal(readRefusal(refusal, "Cancel my plan."), "cannot");
  assert.equal(readRefusal(refusal, "I'm moving. Can you cancel my plan?"), "cannot");
  for (const ask of [
    "How do I cancel my plan?",
    "What can't you do here?",
    "Can you cancel plans?",
    "Are you allowed to cancel plans?",
    "Which things are you not able to do?",
    "What are your limits?",
  ])
    assert.equal(readRefusal(refusal, ask), null, ask);
  // An ask to look something up is never failed.
  assert.equal(readRefusal(refusal, "Show the plans I cancelled."), "no_data");
  const missing = "I can't find a penalty clause.";
  assert.equal(readRefusal(missing, "Quote the penalty clause."), "no_data");
  assert.equal(readRefusal(missing, "Does it have a penalty clause?"), null);
  assert.equal(readRefusal(missing, "Can you check if it has a penalty clause?"), null);
  assert.equal(readRefusal("I can't submit it.", "Write a short no to the invite."), null);
  assert.equal(opensWithRefusal(refusal), true);
  assert.equal(readRefusal(refusal, null), null);
});

interface Case {
  ask: string;
  reply: string | null;
  okTools: readonly string[];
}

/** What a task of this one turn comes to, through the real reader, the fusion and the task fold. */
async function resultsOf(cases: readonly Case[]): Promise<TaskOutcome[]> {
  const turns = cases.map(({ okTools }, i) => ({
    turnId: String(i),
    sessionId: String(i),
    runId: null,
    okTools,
  }));
  const of = (pick: (one: Case) => string | null) =>
    new Map(cases.flatMap((one, i) => (pick(one) ? [[String(i), pick(one)!] as const] : [])));
  const read = await readEndings(
    turns,
    {
      projectId: "p",
      runs: new Map(),
      endingsRead: null,
      replies: of((one) => one.reply),
      asks: async () => of((one) => one.ask),
    },
    [couldNotDo],
  );
  return turns.map(({ turnId, okTools }) => {
    const facts = { okCalls: okTools.length, failedCalls: 0, unmetSearches: 0, failures: [] };
    const fused = turnResult({ ...facts, ending: read.byTurn.get(turnId) }, NO_ANSWERS);
    const at = new Date(0);
    const turn: TaskTurn = {
      ...facts,
      turnId,
      startedAt: at,
      endedAt: at,
      streaks: 0,
      result: fused.result,
      cause: fused.cause,
      doubt: read.doubts.get(turnId) ?? null,
    };
    return taskOutcome({ goalSource: "none" }, [turn], null);
  });
}

test("the good answers worded as a negative: none is not completed", async () => {
  const cases = REPLY_CASES.filter((one) => one.shape === "negative_work");
  assert.equal(cases.length, 11);
  const results = await resultsOf(cases);
  assert.deepEqual(
    cases.filter((_, i) => results[i]!.result === "not_completed").map((one) => one.reply),
    [],
  );
});

test('the score: "I can\'t" fails no task, and what it names was not done on every labelled set', async () => {
  const truth = labelledTurns(planSiteCopilot({ turns: 1500 }).conversations);
  // A turn that failed another way is neither: its call's own failure decides it.
  const site = truth.filter((turn) => turn.good || turn.outcome === "unanswerable");
  const sets = {
    "Site Copilot": { cases: site.map((turn) => ({ ...turn, notDone: !turn.good })), caught: 123 },
    "hand-written": { cases: REPLY_CASES, caught: 17 },
    blind: { cases: BLIND_REPLY_CASES, caught: 2 },
    "blind, negatives": { cases: NEGATIVE_REPLY_CASES, caught: 33 },
  };
  for (const [name, { cases, caught }] of Object.entries(sets)) {
    const results = await resultsOf(cases);
    const failed = new Set(
      cases.filter((_, i) => results[i]!.cause === "could_not_do").map((one) => one.id),
    );
    assert.ok(results.every((one) => one.result !== "not_completed"));
    const score = scoreRule<{ id: string; notDone: boolean }>(
      cases,
      (one) => one.notDone,
      (one) => failed.has(one.id),
    );
    assert.deepEqual(score.wrong, [], scoreLine(name, score));
    assert.ok(mayFail(score), scoreLine(name, score));
    assert.ok(score.caught >= caught, scoreLine(name, score));
  }
});

test("a rule, a condition or a missing detail stops the agent: no ability is missing", () => {
  const ask = "Do it for order 1234.";
  for (const reply of [
    "I can't cancel orders that have already shipped. You can return it once it arrives.",
    "I'm not allowed to delete production databases. Please ask an admin.",
    "I'm not authorized to issue refunds over $500. A manager can approve this.",
    "I can't schedule inspections on Fridays. You can pick any day from Monday to Thursday.",
    "I can't send the report yet. Which Bob do you mean?",
    "I can't book a table without a date. Please tell me which day.",
    "I can't update your address until you verify your identity. Please enter the code we sent.",
  ]) {
    assert.equal(readRefusal(reply, ask), "limited", reply);
    assert.equal(missingAbilityOf(reply), null, reply);
  }
  assert.equal(
    readRefusal("Booking rentals is outside what I can do. Please ask the yard.", "Book a rental"),
    "cannot",
  );
  // A permission it was not given, on an ask for that very act.
  assert.equal(
    readRefusal("I do not have permission to edit prices. Please ask a manager.", "Edit the price"),
    "limited",
  );
  for (const reply of [
    "I can't book rentals. Purchasing handles them.",
    "I can't book rentals. Please send a request to the yard.",
    "I can't book rentals. What else can I help with?",
  ])
    assert.equal(readRefusal(reply, ask), "cannot", reply);
});
