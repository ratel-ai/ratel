import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { AgentBudgetMeter } from "@/components/console/agent/AgentBudgetMeter";
import { OverviewSetupPanel } from "@/components/console/agent/OverviewSetupPanel";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { render, renderWithChunks, visibleText } from "@/lib/views/tasks/test-support";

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
test("the page brings the agent's cards with their buttons: none comes later and moves the widgets", async () => {
  const html = await renderWithChunks(
    createElement(OverviewSetupPanel, { ...PROJECT, initial: [CARD] }),
    () => import("@/components/console/agent/deck/CardDeck"),
  );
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
