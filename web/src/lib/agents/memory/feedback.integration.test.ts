import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import { type AuditStore, createDrizzleAuditStore } from "@/lib/agents/audit/store";
import { actOnAgentCard, type CardActionDeps } from "@/lib/agents/cards/actions";
import { type CardStore, createDrizzleCardStore } from "@/lib/agents/cards/store";
import type { Card } from "@/lib/agents/cards/types";
import type { AgentModel, StepResult } from "@/lib/agents/runtime/model";
import { type RunDeps, runAgentTurn } from "@/lib/agents/runtime/run";
import { createMemoryThreadStore } from "@/lib/agents/threads/test-support";
import { messageText } from "@/lib/agents/threads/types";
import { NOTIFY_TOOL_ID, PROPOSE_TOOL_ID, withCardTools } from "@/lib/agents/tools/cards";
import { buildAgentToolset } from "@/lib/agents/tools/toolset";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { defineOperation } from "@/lib/mcp/registry";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { memoryPromptBlock } from "./domain";
import { learnFromCard } from "./feedback";
import { recallMemory } from "./recall";
import { createDrizzleMemoryStore, type MemoryStore } from "./store";

/**
 * The feedback loop (spec 7, D23): a member rejects a card with feedback, the reject becomes a
 * project memory item, and the next run on the same finding gets the item in its prompt, cannot
 * propose the finding again, and cites the item.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const THREAD = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-11-30T10:00:00Z");
const FINDING = "scorer:refunds-missing";
const USAGE = { inputTokens: 10, outputTokens: 5, cachedTokens: 0 };

type Tools = Record<string, { execute?: (input: unknown, options: unknown) => Promise<unknown> }>;

let client: PGlite;
let cards: CardStore;
let audit: AuditStore;
let memory: MemoryStore;

const auth: McpAuthContext = {
  kind: "project-agent",
  projectId: PROJECT,
  organization: { id: ORG, slug: "acme", effectivePlan: "free" },
};

const changeScorer = defineOperation({
  id: "change_scorer",
  domain: "writes",
  title: "Change scorer",
  description: "Create or change a scorer.",
  scope: "project",
  mutates: true,
  contentAccess: "none",
  params: z.object({ name: z.string() }),
  async execute() {
    return { data: { ok: true } };
  },
});

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
    insert into agent_threads (id, project_id, organization_id, title) values ('${THREAD}', '${PROJECT}', '${ORG}', 'Scorers');
  `);
  const db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  cards = createDrizzleCardStore(db);
  audit = createDrizzleAuditStore(db);
  memory = createDrizzleMemoryStore(db);
});

beforeEach(async () => {
  await client.exec(
    "delete from agent_cards; delete from agent_audit_entries; delete from agent_memory_items",
  );
});

after(async () => {
  await client.close();
});

function cardDeps(user: "ana" | "ben"): CardActionDeps {
  return {
    getSession: async () => ({
      user: { id: user, externalId: user, name: user === "ana" ? "Ana" : "Ben" },
    }),
    findProjectScope: async (projectId) =>
      projectId === PROJECT ? { project: { id: PROJECT }, organization: { id: ORG } } : null,
    isRestricted: async () => false,
    store: cards,
    audit,
    checkApprover: async () => null,
    applyOperation: async () => ({ ok: true, data: {} }),
    postToThread: async () => {},
    learn: async (signal) => {
      await learnFromCard(signal, { store: memory, audit, surface: "ui" });
    },
    surface: "ui",
    now: () => NOW,
  };
}

async function proposal(operationId = "change_scorer"): Promise<Card> {
  const result = await cards.recordFinding(
    {
      projectId: PROJECT,
      organizationId: ORG,
      threadId: THREAD,
      runJobId: null,
      kind: "proposal",
      severity: "medium",
      title: "Add a refunds scorer",
      summary: "Refund answers are not scored.",
      evidence: [],
      action: { operationId, params: { name: "refunds" } },
      dedupeKey: FINDING,
    },
    { dailyCap: 50, minSeverity: "low", dayStart: new Date(0) },
  );
  assert.ok(result.outcome === "created");
  return result.card;
}

test("a reject with feedback becomes an audited project memory item with its card as source", async () => {
  const card = await proposal();
  const rejected = await actOnAgentCard(
    {
      projectId: PROJECT,
      cardId: card.id,
      action: "reject",
      feedback: "The support team scores refunds by hand",
    },
    cardDeps("ana"),
  );
  assert.ok(rejected.ok);

  const items = await memory.list(PROJECT, "ben", NOW);
  assert.equal(items.length, 1);
  const [item] = items;
  assert.deepEqual(
    {
      scope: item?.scope,
      kind: item?.kind,
      source: item?.source,
      sourceId: item?.sourceId,
      sourceThreadId: item?.sourceThreadId,
      findingKey: item?.findingKey,
      signal: item?.signal,
      confidence: item?.confidence,
      author: item?.authorName,
    },
    {
      scope: "project",
      kind: "feedback",
      source: "card",
      sourceId: card.id,
      sourceThreadId: THREAD,
      findingKey: FINDING,
      signal: "reject",
      confidence: 0.9,
      author: "Ana",
    },
  );
  assert.match(item?.content ?? "", /The support team scores refunds by hand/);
  assert.ok(item?.expiresAt && item.expiresAt > NOW, "an old item expires");
  const entries = await audit.listForCard(card.id);
  assert.ok(entries.some((entry) => entry.operationId === "save_agent_memory"));
});

test("the next run on the same finding gets the item, does not propose it again, and cites it", async () => {
  const card = await proposal();
  await actOnAgentCard(
    { projectId: PROJECT, cardId: card.id, action: "reject", feedback: "We score refunds by hand" },
    cardDeps("ana"),
  );
  const [item] = await memory.list(PROJECT, null, NOW);
  assert.ok(item);

  const threads = createMemoryThreadStore();
  const systems: string[] = [];
  let proposed: unknown;
  const steps: Array<(tools: Tools) => Promise<StepResult>> = [
    async (tools) => {
      const input = {
        operationId: "change_scorer",
        params: { name: "refunds" },
        title: "Add a refunds scorer",
        summary: "Refund answers are not scored.",
        severity: "medium",
        evidence: [],
        dedupeKey: FINDING,
      };
      proposed = await tools[PROPOSE_TOOL_ID]?.execute?.(input, {
        toolCallId: "c1",
        messages: [],
        context: {},
      });
      return {
        text: "",
        toolCalls: [{ toolCallId: "c1", toolName: PROPOSE_TOOL_ID, input, output: proposed }],
        responseMessages: [{ role: "assistant", content: "proposed" }],
        finished: false,
        usage: USAGE,
      };
    },
    async () => ({
      text: `The refunds scorer was rejected before [memory:${item.id}]: I do not propose it again.`,
      toolCalls: [],
      responseMessages: [{ role: "assistant", content: "done" }],
      finished: true,
      usage: USAGE,
    }),
  ];
  const model: AgentModel = {
    async step(input) {
      systems.push(input.system);
      const next = steps.shift();
      if (!next) throw new Error("no more steps");
      return next(input.tools as unknown as Tools);
    },
    async decide() {
      return { decision: "queue", usage: USAGE };
    },
  };
  const deps: RunDeps = {
    store: threads.store,
    model,
    toolset: async (thread) =>
      withCardTools(
        await buildAgentToolset(
          { auth },
          { operations: () => [changeScorer], evalsEnabled: async () => false },
        ),
        {
          thread,
          store: { recordFinding: () => Promise.reject(new Error("no card may be made")) },
          limits: { dailyCap: 50, minSeverity: "low" },
          now: () => NOW,
          memory,
        },
      ),
    models: { cheap: "claude-haiku-5-5", strong: "claude-sonnet-5-5" },
    budgetUsd: 10,
    maxSteps: 8,
    price: () => 0,
    track: (_model, call) => call(),
    traceId: () => undefined,
    recall: ({ thread, userId, query }) =>
      recallMemory(memory, { projectId: thread.projectId, userId, query, now: NOW }),
  };
  const posted = await threads.store.postMessage({
    projectId: PROJECT,
    organizationId: ORG,
    authorId: "ben",
    text: "Check the scorers: are refunds scored?",
  });
  assert.ok(posted.runJobId);

  const summary = await runAgentTurn(
    { id: posted.runJobId, projectId: PROJECT, payload: { threadId: posted.threadId } },
    deps,
  );

  assert.equal(summary.status, "idle");
  assert.ok(systems[0]?.includes(`[memory:${item.id}]`), "the item is in the run's prompt");
  assert.ok(systems[0]?.includes("We score refunds by hand"));
  assert.deepEqual(
    {
      error: (proposed as { error?: string }).error,
      memoryId: (proposed as { memoryId?: string }).memoryId,
    },
    { error: "rejected_before", memoryId: item.id },
  );
  const messages = await threads.store.listMessages(posted.threadId);
  assert.match(messageText(messages.at(-1) ?? { parts: [] }), new RegExp(`memory:${item.id}`));
});

test("an accept on the same finding contradicts the reject, which expires", async () => {
  const card = await proposal();
  const ana = { id: "ana", name: "Ana" };
  await learnFromCard(
    { card, signal: "reject", actor: ana, feedback: "Not now", now: NOW },
    { store: memory, audit, surface: "ui" },
  );
  const later = new Date(NOW.getTime() + 60_000);
  await learnFromCard(
    { card, signal: "accept", actor: ana, now: later },
    { store: memory, audit, surface: "ui" },
  );

  assert.equal(await memory.rejectedFinding(PROJECT, FINDING, "scorer", later), null);
  const live = await memory.list(PROJECT, null, later);
  assert.deepEqual(
    live.map((item) => item.signal),
    ["accept"],
  );
});

test("a skip is a weak item of the member's own, which nobody else sees", async () => {
  const card = await proposal();
  const skipped = await actOnAgentCard(
    { projectId: PROJECT, cardId: card.id, action: "skip" },
    cardDeps("ben"),
  );
  assert.ok(skipped.ok);

  const bens = await memory.list(PROJECT, "ben", NOW);
  assert.deepEqual(
    bens.map((item) => ({ scope: item.scope, signal: item.signal, confidence: item.confidence })),
    [{ scope: "user", signal: "skip", confidence: 0.3 }],
  );
  assert.deepEqual(await memory.list(PROJECT, "ana", NOW), []);
});

const rejectAs = (card: Card, feedback?: string) =>
  actOnAgentCard(
    { projectId: PROJECT, cardId: card.id, action: "reject", feedback },
    cardDeps("ana"),
  );

test("a rejected alert stops the alert, not a fix of the same finding", async () => {
  await rejectAs(await proposal("change_alert"));
  const stops = async (next: Parameters<MemoryStore["rejectedFinding"]>[2]) =>
    (await memory.rejectedFinding(PROJECT, FINDING, next, NOW)) !== null;
  assert.equal(await stops("alert"), true);
  assert.equal(await stops("scorer"), true, "one more way to watch it");
  assert.equal(await stops("fix"), false);
  assert.equal(await stops("notice"), false, "a fix in the team's code");
  const [item] = await memory.list(PROJECT, null, NOW);
  assert.equal(item?.cardType, "alert");
  assert.match(
    memoryPromptBlock(item ? [item] : []),
    /confidence 0\.6, card type alert, finding scorer:refunds-missing\) Ana rejected/,
  );
});

test("a rejected fix stops every card of the finding, and an alert reject before it stays", async () => {
  await rejectAs(await proposal("change_alert"));
  await rejectAs(await proposal("edit_prompt"));
  for (const next of ["fix", "notice", "alert"] as const) {
    assert.ok(await memory.rejectedFinding(PROJECT, FINDING, next, NOW), next);
  }
  // The team accepts the fix later: the fix is wanted, the alert still is not.
  const fix = await proposal("edit_prompt");
  await learnFromCard(
    { card: fix, signal: "accept", actor: { id: "ana", name: "Ana" }, now: NOW },
    { store: memory, audit, surface: "ui" },
  );
  assert.equal(await memory.rejectedFinding(PROJECT, FINDING, "fix", NOW), null);
  assert.ok(await memory.rejectedFinding(PROJECT, FINDING, "alert", NOW));
});

test("a reject whose card is gone stops every card of the finding", async () => {
  await rejectAs(await proposal("change_alert"));
  await client.exec("delete from agent_cards");
  assert.ok(await memory.rejectedFinding(PROJECT, FINDING, "fix", NOW));
});

test("after a rejected alert, the agent's card tools take a fix of the finding and refuse the alert", async () => {
  await rejectAs(await proposal("change_alert"));
  const threads = createMemoryThreadStore();
  const { threadId } = await threads.store.postMessage({
    projectId: PROJECT,
    organizationId: ORG,
    authorId: "ben",
    text: "Sweep",
  });
  const thread = await threads.store.getThread(threadId);
  assert.ok(thread);
  const operation = (id: string) => defineOperation({ ...changeScorer, id });
  const { tools } = withCardTools(
    await buildAgentToolset(
      { auth },
      {
        operations: () => [operation("change_alert"), operation("edit_prompt")],
        evalsEnabled: async () => false,
      },
    ),
    {
      thread: { ...thread, id: THREAD },
      store: cards,
      limits: { dailyCap: 50, minSeverity: "low" },
      now: () => NOW,
      memory,
    },
  );
  const make = async (tool: string, operationId?: string) =>
    (await (tools as unknown as Tools)[tool]?.execute?.(
      {
        title: "Refunds",
        summary: "The fix.",
        severity: "low",
        evidence: [],
        dedupeKey: FINDING,
        ...(operationId ? { operationId, params: { name: "refunds" } } : {}),
      },
      { toolCallId: "c1", messages: [], context: {} },
    )) as { error?: string; outcome?: string };
  assert.equal((await make(PROPOSE_TOOL_ID, "change_alert")).error, "rejected_before");
  assert.equal((await make(PROPOSE_TOOL_ID, "edit_prompt")).outcome, "created");
  await client.exec("update agent_cards set status = 'expired' where status = 'open'");
  assert.equal((await make(NOTIFY_TOOL_ID)).outcome, "created");
});
