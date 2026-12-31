import assert from "node:assert/strict";
import { test } from "node:test";
import { type ComponentProps, createElement } from "react";
import { AgentBudgetMeter } from "@/components/console/agent/AgentBudgetMeter";
import { AgentCard, type CardParts } from "@/components/console/agent/AgentCard";
import { CardLookProvider } from "@/components/console/agent/CardLook";
import DeckBack from "@/components/console/agent/deck/DeckBack";
import { DeckSeat } from "@/components/console/agent/deck/DeckSeat";
import { OverviewSetupPanel } from "@/components/console/agent/OverviewSetupPanel";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { render, visibleText } from "@/lib/views/tasks/test-support";

const PROJECT = { projectId: "11111111-1111-4111-8111-111111111111" };

const CARD: NeedsYouCard = {
  id: "c1",
  kind: "proposal",
  status: "open",
  outcome: null,
  severity: "medium",
  title: "Alert me when check_refund fails",
  summary: "It failed 18 times in 24 hours.",
  why: null,
  evidence: [],
  visual: null,
  action: null,
  threadId: null,
  threadHref: null,
  findings: 1,
  resolution: null,
  feedback: null,
  failure: null,
  myState: null,
  actions: ["accept", "reject"],
  links: [],
  origin: null,
  createdAt: "2026-12-29T10:00:00.000Z",
  updatedAt: "2026-12-29T10:00:00.000Z",
  seen: "1",
  effects: [],
  fix: null,
  published: null,
  setup: null,
};

// The page is drawn on the server, before the state of the agent is in the browser.
test("the page brings the agent's cards with their buttons: none comes later and moves the widgets", () => {
  const html = render(createElement(OverviewSetupPanel, { ...PROJECT, initial: [CARD] }));
  const text = visibleText(html);
  assert.match(text, /Alert me when check_refund fails/);
  assert.match(text, /Accept/);
  assert.match(html, /\sinert(?:=""|\s|>)/, "the buttons wait for the state that they act on");
});

test("the page brings All quiet too, and says when the setup could not be read", () => {
  const quiet = visibleText(render(createElement(OverviewSetupPanel, { ...PROJECT, initial: [] })));
  assert.match(quiet, /All quiet/);
  const unread = render(
    createElement(OverviewSetupPanel, { ...PROJECT, initial: [], unread: true }),
  );
  assert.doesNotMatch(visibleText(unread), /All quiet/);
});

test("a card of the deck names its alert on the front and on the back", () => {
  const action = {
    operationId: "change_alert",
    params: { action: "create", alert: { name: "Handoffs" } },
  };
  const nothing = () => {};
  const sides = {
    front: (parts: CardParts) =>
      createElement(DeckSeat, {
        ...PROJECT,
        parts,
        depth: 0,
        stage: null,
        moved: false,
        backed: false,
        onBack: nothing,
        onTurn: nothing,
        onShow: nothing,
        onStageGone: nothing,
      }),
    back: (parts: CardParts) => createElement(DeckBack, { parts, onTurn: nothing }),
  };
  for (const [side, frame] of Object.entries(sides)) {
    const card = createElement(AgentCard, {
      ...PROJECT,
      card: { ...CARD, action },
      size: "large",
      frame,
    });
    const inDeck = { look: "deck" } as ComponentProps<typeof CardLookProvider>;
    const text = visibleText(render(createElement(CardLookProvider, inDeck, card)));
    assert.match(text, /Alert\s*Handoffs/, side);
    assert.doesNotMatch(text, /Monitoring/, side);
  }
});

test("a note of the edition that draws nothing leaves no space under the meter", () => {
  const meter = {
    title: "Weekly agent budget",
    percent: 83,
    status: "83% used",
    tone: "warning" as const,
    resets: null,
  };
  const closed = createElement(() => null);
  const html = render(createElement(AgentBudgetMeter, { meter, upsell: closed }));
  assert.match(html, /<div class="[^"]*empty:hidden[^"]*"><\/div>/);
});
