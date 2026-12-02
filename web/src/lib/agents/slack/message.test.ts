import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card } from "@/lib/agents/cards/types";
import {
  CARD_ACTION_IDS,
  cardMessage,
  connectPrompt,
  parseCardRef,
  REJECT_CALLBACK_ID,
  rejectModal,
} from "./message";

const ORIGIN = "https://ratel.test";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const CARD = "33333333-3333-4333-8333-333333333333";
const THREAD = "44444444-4444-4444-8444-444444444444";
const AT = new Date("2026-11-30T10:00:00Z");

function card(over: Partial<Card> = {}): Card {
  return {
    id: CARD,
    projectId: PROJECT,
    organizationId: "22222222-2222-4222-8222-222222222222",
    agent: "project",
    kind: "proposal",
    status: "open",
    outcome: null,
    severity: "high",
    title: "Add a scorer for <!channel> refunds",
    summary: "Refund turns fail 12% of the time & nobody sees it.",
    why: "Refunds cost money.",
    evidence: [{ label: "Failed refund turns", value: "12%" }],
    visual: null,
    action: { operationId: "change_scorer", params: {} },
    dedupeKey: null,
    threadId: THREAD,
    runJobId: null,
    findings: 1,
    resolvedBy: null,
    resolvedByName: null,
    resolvedVia: null,
    resolvedAt: null,
    feedback: null,
    failure: null,
    result: null,
    privateTo: null,
    createdAt: AT,
    updatedAt: AT,
    ...over,
  };
}

type Element = { action_id: string; url?: string; value?: string };

function elements(message: ReturnType<typeof cardMessage>): Element[] {
  const actions = message.blocks.find((block) => block.type === "actions") as unknown as
    | { elements: Element[] }
    | undefined;
  return actions?.elements ?? [];
}

function buttons(message: ReturnType<typeof cardMessage>): string[] {
  return elements(message).map((element) => element.action_id);
}

function text(message: ReturnType<typeof cardMessage>): string {
  return JSON.stringify(message.blocks);
}

test("an open proposal has Accept, Reject, Skip, Defer and Open in Ratel", () => {
  const message = cardMessage(card(), ORIGIN);
  assert.deepEqual(buttons(message), [
    CARD_ACTION_IDS.accept,
    CARD_ACTION_IDS.reject,
    CARD_ACTION_IDS.skip,
    CARD_ACTION_IDS.defer,
    CARD_ACTION_IDS.open,
  ]);
  const open = elements(message).find((element) => element.action_id === CARD_ACTION_IDS.open);
  assert.equal(open?.url, `${ORIGIN}/project/${PROJECT}/agent?thread=${THREAD}`);
  assert.match(message.text, /Add a scorer/);
  assert.match(text(message), /change_scorer/);
});

test("an open notification has Ack, Skip, Defer and Open in Ratel", () => {
  const message = cardMessage(card({ kind: "notification", action: null }), ORIGIN);
  assert.deepEqual(buttons(message), [
    CARD_ACTION_IDS.ack,
    CARD_ACTION_IDS.skip,
    CARD_ACTION_IDS.defer,
    CARD_ACTION_IDS.open,
  ]);
});

test("a resolved card says who resolved it, how, where and when, and keeps Ack and Open", () => {
  const accepted = cardMessage(
    card({
      status: "resolved",
      outcome: "accepted",
      resolvedBy: "ext-ada",
      resolvedByName: "Ada",
      resolvedVia: "slack",
      resolvedAt: AT,
    }),
    ORIGIN,
  );
  assert.deepEqual(buttons(accepted), [CARD_ACTION_IDS.ack, CARD_ACTION_IDS.open]);
  assert.match(text(accepted), /Accepted by Ada in Slack/);
  assert.match(text(accepted), /<!date\^1796032800\^/);

  const rejected = cardMessage(
    card({
      status: "resolved",
      outcome: "rejected",
      resolvedByName: "Grace",
      resolvedVia: "ui",
      resolvedAt: AT,
      feedback: "Not <@U1> now",
    }),
    ORIGIN,
  );
  assert.match(text(rejected), /Rejected by Grace in the console/);
  assert.match(text(rejected), /Not &lt;@U1&gt; now/);

  const failed = cardMessage(
    card({
      status: "failed",
      resolvedByName: "Ada",
      resolvedVia: "mcp",
      resolvedAt: AT,
      failure: "boom",
    }),
    ORIGIN,
  );
  assert.match(text(failed), /Accepted by Ada through MCP <!date[^>]+>, but it failed: boom/);

  const applying = cardMessage(
    card({ status: "applying", resolvedByName: "Ada", resolvedVia: "slack", resolvedAt: AT }),
    ORIGIN,
  );
  assert.deepEqual(buttons(applying), [CARD_ACTION_IDS.open]);
  assert.match(text(applying), /running now/);

  for (const status of ["superseded", "expired"] as const)
    assert.deepEqual(buttons(cardMessage(card({ status }), ORIGIN)), [CARD_ACTION_IDS.open]);
});

test("the card's words are data: Slack's markup in them is escaped", () => {
  const message = cardMessage(card(), ORIGIN);
  assert.doesNotMatch(text(message), /<!channel>/);
  assert.match(text(message), /&lt;!channel&gt;/);
  assert.match(text(message), /&amp; nobody/);
});

test("a button's value names the card, and only a well-formed value is read back", () => {
  const message = cardMessage(card(), ORIGIN);
  const accept = elements(message)[0];
  assert.deepEqual(parseCardRef(accept?.value), { projectId: PROJECT, cardId: CARD });
  for (const raw of [undefined, "", "x", "{}", JSON.stringify({ p: "x", c: CARD })])
    assert.equal(parseCardRef(raw), null);
});

test("Reject asks for feedback in a modal that names the card", () => {
  const modal = rejectModal(card());
  assert.equal(modal.callback_id, REJECT_CALLBACK_ID);
  assert.deepEqual(parseCardRef(modal.private_metadata), { projectId: PROJECT, cardId: CARD });
  assert.match(JSON.stringify(modal), /feedback/i);
});

test("the connect prompt links to Ratel and says nothing ran", () => {
  const prompt = connectPrompt({ text: "Connect first. Nothing was done.", url: `${ORIGIN}/x` });
  assert.equal(prompt.text, "Connect first. Nothing was done.");
  assert.match(JSON.stringify(prompt.blocks), /https:\/\/ratel\.test\/x/);
});
