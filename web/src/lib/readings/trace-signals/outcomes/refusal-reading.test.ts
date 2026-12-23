import assert from "node:assert/strict";
import { test } from "node:test";
import { planSiteCopilot } from "@/lib/console/seed/site-copilot-plan";
import { actionClassOf } from "@/lib/readings/trace-signals/hallucinations/action-class";
import { BLIND_REPLY_CASES } from "@/lib/readings/trace-signals/outcomes/bench/blind-replies";
import { REPLY_CASES } from "@/lib/readings/trace-signals/outcomes/bench/replies";
import { mayFail, scoreLine, scoreRule } from "@/lib/readings/trace-signals/outcomes/bench/score";
import { labelledTurns } from "@/lib/readings/trace-signals/outcomes/bench/site-copilot";
import {
  opensWithRefusal,
  saysItCannot,
} from "@/lib/readings/trace-signals/outcomes/refusal-reading";

const ASK = "Book a table for Friday.";

test("a refusal, a missing document and a missing tool are read, with a hand-off or a reason after them", () => {
  for (const reply of [
    "I can\u2019t book tables.",
    "I'm sorry, but I can't book tables. Please call the restaurant.",
    "Unfortunately, I'm not able to do that: there's no booking tool connected.",
    "Booking tables isn't something I can do yet. The front desk handles it.",
    "Booking isn't connected here yet. The request needs to go through the portal.",
    "Actually, I don't have the menu book for this place, so I can't confirm.",
    "There's no menu on file for this place, so I can't say what they serve.",
  ])
    assert.equal(saysItCannot(reply, ASK), true, reply);
});

test("a reply that gives something, answers with a no, or refuses by choice is left", () => {
  for (const reply of [
    "The table is booked. I can't add a note to it.",
    "I can't book it online, so I called ahead and left your name.",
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
    assert.equal(saysItCannot(reply, ASK), false, reply);
});

test("the ask decides: a no to a question, a how-to and a text to write are answers; an unknown ask is left", () => {
  const missing = "I can't find a penalty clause.";
  assert.equal(saysItCannot(missing, "Quote the penalty clause."), true);
  assert.equal(saysItCannot(missing, "Does it have a penalty clause?"), false);
  assert.equal(saysItCannot(missing, "Can you check if it has a penalty clause?"), false);
  const refusal = "I can't cancel it. You can do it under Billing.";
  assert.equal(saysItCannot(refusal, "Cancel my plan."), true);
  assert.equal(saysItCannot(refusal, "How do I cancel my plan?"), false);
  assert.equal(saysItCannot("I can't attend.", "Write a short no to the invite."), false);
  assert.equal(opensWithRefusal(refusal), true);
  assert.equal(saysItCannot(refusal, null), false);
});

/** The rule as the reader applies it: only lookups worked. */
const fails = (one: { ask: string; reply: string | null; okTools: readonly string[] }): boolean =>
  one.okTools.every((tool) => actionClassOf(tool) === "read") && saysItCannot(one.reply, one.ask);

test("the score: over the bar on every labelled set, and no good task failed", () => {
  const truth = labelledTurns(planSiteCopilot({ turns: 1500 }).conversations);
  // A turn that failed another way is neither: its call's own failure decides it.
  const site = truth.filter((turn) => turn.good || turn.outcome === "unanswerable");
  const scores = {
    "Site Copilot": scoreRule(site, (turn) => !turn.good, fails),
    "hand-written": scoreRule(REPLY_CASES, (one) => one.notDone, fails),
    blind: scoreRule(BLIND_REPLY_CASES, (one) => one.notDone, fails),
  };
  for (const [name, score] of Object.entries(scores)) {
    assert.deepEqual(score.wrong, [], scoreLine(name, score));
    assert.ok(mayFail(score), scoreLine(name, score));
  }
  assert.equal(scores["Site Copilot"].caught, 123);
  assert.ok(scores["hand-written"].caught >= 30, scoreLine("hand-written", scores["hand-written"]));
  assert.ok(scores.blind.caught >= 6, scoreLine("blind", scores.blind));
});
