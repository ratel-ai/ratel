import assert from "node:assert/strict";
import { test } from "node:test";
import {
  REPLY_QUESTION,
  replyContent,
  replyReactionByRule,
  replyReactionOf,
} from "@/lib/readings/trace-signals/outcomes/reply-reading";

test("a reply that concedes, apologises or admits says the person corrected the agent", () => {
  for (const reply of [
    "You're right, I stopped early. The other 7 are set to Friday now.",
    "Sorry about that. All six tasks are unassigned now.",
    "My mistake: I archived the active project. Restored it.",
    "Haklısınız. Dört görevi de Launch projesine taşıdım.",
    "Tienes razón, las fechas no debían estar.",
  ]) {
    assert.equal(replyReactionByRule(reply), "corrects", reply);
  }
});

test("an apology in a turn whose own call failed is about that call; a concession still is not", () => {
  const apology = "I'm sorry, the booking service didn't respond, so I can't confirm the table.";
  assert.equal(replyReactionByRule(apology), "corrects");
  assert.equal(replyReactionByRule(apology, { failedCall: true }), null);
  for (const reply of [
    "Sorry about that, it came through this time.",
    "I apologize, the search timed out.",
    "Perdón, el servicio no responde.",
  ])
    assert.equal(replyReactionByRule(reply, { failedCall: true }), null, reply);
  for (const reply of [
    "You're right, that was the wrong table. The booking service is down, sorry.",
    "I made a mistake in the first quote, and the price service just failed.",
    "My mistake, I read the wrong date.",
  ])
    assert.equal(replyReactionByRule(reply, { failedCall: true }), "corrects", reply);
});

test("a welcome says the person was satisfied", () => {
  assert.equal(replyReactionByRule("You're welcome."), "satisfied");
  assert.equal(replyReactionByRule("Glad that's sorted."), "satisfied");
});

test("a handoff or a retry in a reply says nothing of the person", () => {
  for (const reply of [
    "I handed the build to a second agent. It reports back when the tests pass.",
    "The new table lists 10 agents and what each one escalates.",
    "You can reach our support team at support@example.com.",
    "Let me try that again with the full list.",
    "If the store is down, the batch is kept and trying again is safe.",
  ])
    assert.equal(replyReactionByRule(reply), null, reply);
});

test("a reply that says nothing about the message it answers reads as nothing", () => {
  for (const reply of [
    'Restored "Onboarding v2" and archived "Onboarding 2024" instead.',
    'Created INF-90 "Renew the SSL cert" in Infra.',
    "Anything else?",
    "",
    null,
  ]) {
    assert.equal(replyReactionByRule(reply), null, String(reply));
  }
  // Sympathy is not an apology for the agent's own work.
  assert.equal(
    replyReactionByRule("I'm sorry to hear the release slipped. Here are the open tasks."),
    null,
  );
});

test("the reply question reads the work before and the reply; can't tell and abstentions read as nothing", () => {
  assert.equal(
    replyContent(
      [{ tool: "manage_project", outcome: "ok" }],
      "Restored v2 and archived the 2024 one instead.",
    ),
    "The agent did: manage_project (ok)\nThen the person sent a message. The agent replied: Restored v2 and archived the 2024 one instead.",
  );
  assert.deepEqual(
    REPLY_QUESTION.options?.map((option) => option.option),
    ["satisfied", "corrects", "repeats", "asks_human", "new_request", "cant_tell"],
  );
  assert.equal(replyReactionOf({ answer: "corrects", probability: 0.93 }), "corrects");
  assert.equal(replyReactionOf({ answer: "cant_tell", probability: 0.9 }), null);
  assert.equal(replyReactionOf({ answer: "unknown", probability: null }), null);
  assert.equal(replyReactionOf(undefined), null);
});
