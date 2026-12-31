import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { AgentChat } from "@/components/console/agent/AgentMessage";
import { AgentUsageView } from "@/components/console/agent/AgentUsage";
import { answerFinding } from "@/lib/agents/cards/answer";
import type { MessageDto } from "@/lib/agents/threads/dto";
import { failureWords } from "@/lib/agents/threads/refused-ask";
import type { AgentThread } from "@/lib/agents/threads/types";
import type { AgentBudgetAnswer } from "@/lib/contracts/entitlements";
import { render, visibleText } from "@/lib/views/tasks/test-support";
import { agentBudgetGate } from "./gate";

type Refused = Extract<AgentBudgetAnswer, { allowed: false }>;

const REFUSED: Refused = {
  allowed: false,
  cap: "organization",
  resetsAt: "2027-01-02T15:48:58.000Z",
  message: "This organization used its weekly budget. Change it in https://example.com/budget.",
};
const LINE = "The agent’s budget is used. It resets on Sat 2 Jan.";

/** A thread whose last run the gate refused, as the browser reads it: also after a reload. */
async function refusedThread(refused = REFUSED) {
  const answer = await agentBudgetGate(async () => refused)({
    organizationId: "org",
    userId: "me",
    reserveUsd: 0.05,
  });
  assert.ok(!answer.allowed);
  const { message, limit } = answer;
  const base = { authorName: null, createdAt: "2026-12-29T10:00:00.000Z", seen: true };
  const messages: MessageDto[] = [
    {
      ...base,
      id: "1",
      author: "human",
      authorId: "me",
      parts: [{ type: "text", text: "Why do refund retries fail?" }],
    },
    {
      ...base,
      id: "2",
      author: "system",
      authorId: null,
      parts: [
        { type: "text", text: message },
        ...(limit ? [{ type: "limit" as const, ...limit }] : []),
      ],
    },
  ];
  return { messages, failure: message, limit };
}

const chat = (messages: MessageDto[], failure: string | null) =>
  visibleText(
    render(createElement(AgentChat, { messages, viewerId: "me", working: false, failure })),
  ).trim();

test("a refused ask shows one short line, one time", async () => {
  const { messages, failure } = await refusedThread();
  const text = chat(messages, failure);
  assert.equal(text.split(LINE).length - 1, 1);
  assert.doesNotMatch(text, /https?:|GMT|organization/);
});

test("the person's own budget is named as theirs, and a reset that is not known is not said", async () => {
  const { messages, failure } = await refusedThread({ ...REFUSED, cap: "user", resetsAt: null });
  assert.match(chat(messages, failure), /Your agent budget is used\.$/);
});

test("any other stop shows its own words, one time, and a failure with no message shows", async () => {
  const unchecked = await refusedThread({
    ...REFUSED,
    resetsAt: null,
    message: "The budget could not be checked.",
    unchecked: true,
  });
  const text = chat(unchecked.messages, unchecked.failure);
  assert.equal(text.split("The budget could not be checked.").length - 1, 1);
  const died = chat(unchecked.messages.slice(0, 1), "The run died.");
  assert.match(died, /The run died\.$/);
  // A run that broke leaves the kind of its error beside the words that the thread has.
  const broke = chat(unchecked.messages, `${unchecked.failure} (TypeError)`);
  assert.doesNotMatch(broke, /TypeError/);
});

test("the toasts, the answer card and the usage page say the same line", async () => {
  const { messages, failure, limit } = await refusedThread();
  assert.equal(failureWords(messages, failure), LINE);
  const thread = { id: "t", projectId: "p", organizationId: "o", title: "Why?" } as AgentThread;
  const card = answerFinding(thread, { status: "stopped", answer: null, error: failure, limit });
  assert.equal(card.summary, LINE);
  const usage = visibleText(
    render(
      createElement(AgentUsageView, {
        projectId: "p",
        windowDays: 7,
        limit: REFUSED,
        usage: null,
        upsell: null,
      }),
    ),
  );
  assert.ok(usage.includes(LINE));
  assert.doesNotMatch(usage, /https?:/);
});
