import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolSet } from "ai";
import { z } from "zod";
import { countingCardStore, ensureAnswerCard } from "@/lib/agents/cards/answer";
import type { CardStore, FindingInput } from "@/lib/agents/cards/store";
import { createMemoryThreadStore } from "@/lib/agents/threads/test-support";
import { NOTIFY_TOOL_ID, PROPOSE_TOOL_ID, withCardTools } from "@/lib/agents/tools/cards";
import { buildAgentToolset } from "@/lib/agents/tools/toolset";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { defineOperation } from "@/lib/mcp/registry";
import type { AgentModel, StepResult } from "./model";
import { runAgentTurn } from "./run";

/**
 * A member's background ask (plan decision private-cards), run end to end with a fake model: the
 * run ends with exactly one card, private to the member, whether the model made it or not.
 */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const USAGE = { inputTokens: 100, outputTokens: 20, cachedTokens: 0 };
const auth: McpAuthContext = {
  kind: "project-agent",
  projectId: PROJECT,
  organization: { id: ORG, slug: "acme", effectivePlan: "free" },
};
const deleteAlert = defineOperation({
  id: "delete_alert",
  domain: "writes",
  title: "Delete alert",
  description: "Delete an alert rule.",
  scope: "project",
  mutates: true,
  contentAccess: "none",
  params: z.object({ alertId: z.string() }),
  async execute() {
    return { data: { deleted: true } };
  },
});

type Step = (tools: ToolSet) => Promise<StepResult>;

const say =
  (text: string): Step =>
  async () => ({
    text,
    toolCalls: [],
    responseMessages: [{ role: "assistant", content: text }],
    finished: true,
    usage: USAGE,
  });

const card =
  (toolId: string, input: Record<string, unknown>): Step =>
  async (tools) => {
    const output = await tools[toolId]?.execute?.(input, {
      toolCallId: "call-1",
      messages: [],
      context: {},
    });
    return {
      text: "",
      toolCalls: [{ toolCallId: "call-1", toolName: toolId, input, output }],
      responseMessages: [{ role: "assistant", content: `called ${toolId}` }],
      finished: false,
      usage: USAGE,
    };
  };

async function ask(steps: Step[]) {
  const threads = createMemoryThreadStore();
  const recorded: FindingInput[] = [];
  const cards: Pick<CardStore, "recordFinding"> = {
    async recordFinding(input) {
      recorded.push(input);
      return { outcome: "created", card: { id: `card-${recorded.length}` } as never };
    },
  };
  const counting = countingCardStore(cards);
  const posted = await threads.store.postMessage({
    projectId: PROJECT,
    organizationId: ORG,
    authorId: "user_1",
    authorName: "Ana",
    text: "Which alert is noisy?",
    privateTo: "user_1",
    answerAsCard: true,
  });
  const model: AgentModel = {
    async step({ tools }) {
      const next = steps.shift();
      if (!next) throw new Error("no more steps");
      return next(tools);
    },
    async decide() {
      return { decision: "queue", usage: USAGE };
    },
  };
  await runAgentTurn(
    { id: posted.runJobId ?? "", projectId: PROJECT, payload: { threadId: posted.threadId } },
    {
      store: threads.store,
      model,
      toolset: async (thread) =>
        withCardTools(
          await buildAgentToolset(
            { auth },
            { operations: () => [deleteAlert], evalsEnabled: async () => false },
          ),
          { thread, store: counting.store, limits: { dailyCap: 20, minSeverity: "low" } },
        ),
      models: { cheap: "claude-haiku-5-5", strong: "claude-sonnet-5-5" },
      budgetUsd: 10,
      maxSteps: 8,
      price: () => 0.01,
      track: (_model, call) => call(),
      traceId: () => undefined,
      onFinish: (thread, outcome) =>
        ensureAnswerCard(thread, outcome, {
          store: cards,
          made: counting.made(),
          now: new Date(),
        }),
    },
  );
  return { recorded, usage: threads.usage };
}

const finding = {
  severity: "medium",
  title: "The checkout alert fires 40 times a day",
  summary: "It fires on every deploy.",
  evidence: [{ label: "Fires a day", value: "40" }],
};

test("an answer the model puts on a card is the one private card", async () => {
  const { recorded, usage } = await ask([card(NOTIFY_TOOL_ID, finding), say("Done.")]);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0]?.kind, "notification");
  assert.equal(recorded[0]?.privateTo, "user_1");
  assert.ok(
    usage.every((record) => record.userId === "user_1"),
    "usage names the member",
  );
});

test("a change to make is the one private proposal", async () => {
  const { recorded } = await ask([
    card(PROPOSE_TOOL_ID, { ...finding, operationId: "delete_alert", params: { alertId: "a1" } }),
    say("I proposed to delete it."),
  ]);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0]?.kind, "proposal");
  assert.equal(recorded[0]?.privateTo, "user_1");
  assert.deepEqual(recorded[0]?.action, { operationId: "delete_alert", params: { alertId: "a1" } });
});

test("a run that made no card gets its last answer wrapped in one private notification", async () => {
  const { recorded } = await ask([say("The checkout alert is the noisy one: 40 a day.")]);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0]?.kind, "notification");
  assert.equal(recorded[0]?.privateTo, "user_1");
  assert.equal(recorded[0]?.title, "Which alert is noisy?");
  assert.equal(recorded[0]?.summary, "The checkout alert is the noisy one: 40 a day.");
});
