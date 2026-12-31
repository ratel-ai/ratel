import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import type {
  CardStore,
  FindingInput,
  FindingLimits,
  FindingResult,
} from "@/lib/agents/cards/store";
import type { Card } from "@/lib/agents/cards/types";
import type { AgentThread } from "@/lib/agents/threads/types";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { defineOperation } from "@/lib/mcp/registry";
import { cardLimits, NOTIFY_TOOL_ID, PROPOSE_TOOL_ID, withCardTools } from "./cards";
import { buildAgentToolset } from "./toolset";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const auth: McpAuthContext = {
  kind: "project-agent",
  projectId: PROJECT,
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};
const thread: AgentThread = {
  id: "thread-1",
  projectId: PROJECT,
  organizationId: "org-1",
  agent: "project",
  userId: null,
  title: "Scorers",
  status: "running",
  runJobId: "job-1",
  lastError: null,
  traceId: null,
  createdBy: "user-1",
  privateTo: null,
  reachOrganizationId: null,
  mode: "chat",
  createdAt: new Date(),
  lastMessageAt: new Date(),
};

const changeScorer = defineOperation({
  id: "change_scorer",
  domain: "writes",
  title: "Change scorer",
  description: "Create or change a scorer.",
  scope: "project",
  mutates: true,
  contentAccess: "none",
  secretParams: ["apiKey"],
  params: z.object({
    name: z.string().min(1),
    threshold: z.number().min(0).max(1),
    apiKey: z.string().optional(),
  }),
  async execute() {
    return { data: { id: "s1" } };
  },
});
const listScorers = defineOperation({
  id: "list_scorers",
  domain: "observability",
  title: "Scorers",
  description: "List the scorers.",
  scope: "project",
  mutates: false,
  contentAccess: "none",
  params: z.object({}),
  async execute() {
    return { data: [] };
  },
});
const runEval = defineOperation({
  id: "run_eval",
  domain: "writes",
  title: "Run eval",
  description: "Run an eval.",
  scope: "project",
  mutates: true,
  contentAccess: "none",
  params: z.object({ evalId: z.string() }),
  async execute() {
    return { data: {} };
  },
});

function fakeStore(result?: (input: FindingInput) => FindingResult) {
  const calls: Array<{ input: FindingInput; limits: FindingLimits }> = [];
  const store: Pick<CardStore, "recordFinding"> = {
    async recordFinding(input, limits) {
      calls.push({ input, limits });
      return result?.(input) ?? { outcome: "created", card: cardOf(input) };
    },
  };
  return { store, calls };
}

async function tools(
  store: Pick<CardStore, "recordFinding">,
  requireVisual = false,
  inThread: AgentThread = thread,
) {
  // The evals flag is off for this caller, so `run_eval` is not in the toolset.
  const toolset = await buildAgentToolset(
    { auth },
    {
      operations: ({ evals }) =>
        evals ? [changeScorer, listScorers, runEval] : [changeScorer, listScorers],
      evalsEnabled: async () => false,
      dispatch: async () => ({ isError: false, data: {} }) as never,
    },
  );
  return withCardTools(toolset, {
    thread: inThread,
    store,
    limits: { dailyCap: 5, minSeverity: "low" },
    now: () => new Date("2026-11-30T15:30:00Z"),
    requireVisual,
  });
}

async function call(toolset: Awaited<ReturnType<typeof tools>>, id: string, input: unknown) {
  const execute = toolset.tools[id]?.execute;
  assert.ok(execute, `tool ${id} exists`);
  return execute(input as never, { toolCallId: "c1", messages: [], context: {} } as never);
}

const card = {
  title: "Score refund answers",
  summary: "Refund answers have no scorer.",
  severity: "medium",
};

test("propose_action makes a proposal card in the thread with the operation call", async () => {
  const { store, calls } = fakeStore();
  const toolset = await tools(store);
  const result = await call(toolset, PROPOSE_TOOL_ID, {
    ...card,
    operationId: "change_scorer",
    params: { name: "refunds", threshold: 0.7 },
    dedupeKey: "scorer:refunds",
  });
  assert.equal(result.outcome, "created");
  assert.equal(result.summary, "Made card: Score refund answers");
  const [{ input, limits }] = calls as [(typeof calls)[number]];
  assert.equal(input.kind, "proposal");
  assert.deepEqual(input.action, {
    operationId: "change_scorer",
    params: { name: "refunds", threshold: 0.7 },
  });
  assert.equal(input.threadId, "thread-1");
  assert.equal(input.runJobId, "job-1");
  assert.equal(input.dedupeKey, "scorer:refunds");
  assert.deepEqual(limits, {
    dailyCap: 5,
    minSeverity: "low",
    dayStart: new Date("2026-11-30T00:00:00Z"),
  });
  assert.equal(toolset.riskOf(PROPOSE_TOOL_ID), "propose");
  assert.equal(toolset.riskOf(NOTIFY_TOOL_ID), "propose");
});

test("propose_action checks the params against the operation's schema and never stores a secret", async () => {
  const { store, calls } = fakeStore();
  const toolset = await tools(store);
  const invalid = await call(toolset, PROPOSE_TOOL_ID, {
    ...card,
    operationId: "change_scorer",
    params: { name: "", threshold: 3 },
  });
  assert.equal(invalid.error, "invalid_params");
  assert.equal(invalid.issues.length, 2);
  assert.equal(calls.length, 0);

  await call(toolset, PROPOSE_TOOL_ID, {
    ...card,
    operationId: "change_scorer",
    params: { name: "refunds", threshold: 0.5, apiKey: "sk-secret" },
  });
  assert.deepEqual(calls[0]?.input.action?.params, { name: "refunds", threshold: 0.5 });
});

test("propose_action refuses an unknown operation, a flag-off one, and a read", async () => {
  const { store, calls } = fakeStore();
  const toolset = await tools(store);
  const unknown = await call(toolset, PROPOSE_TOOL_ID, {
    ...card,
    operationId: "drop_project",
    params: {},
  });
  assert.equal(unknown.error, "unknown_operation");
  const flagOff = await call(toolset, PROPOSE_TOOL_ID, {
    ...card,
    operationId: "run_eval",
    params: { evalId: "e1" },
  });
  assert.equal(flagOff.error, "unknown_operation");
  const read = await call(toolset, PROPOSE_TOOL_ID, {
    ...card,
    operationId: "list_scorers",
    params: {},
  });
  assert.equal(read.error, "not_an_action");
  assert.equal(calls.length, 0);
});

test("notify_team makes a notification card with no action", async () => {
  const { store, calls } = fakeStore();
  const toolset = await tools(store);
  const result = await call(toolset, NOTIFY_TOOL_ID, {
    ...card,
    severity: "high",
    visual: [{ type: "traces", traceIds: ["t1", "t2"] }],
    evidence: [{ label: "Failed refunds", value: "12", traceIds: ["t1"] }],
  });
  assert.equal(result.outcome, "created");
  const input = calls[0]?.input;
  assert.equal(input?.kind, "notification");
  assert.equal(input?.action, undefined);
  assert.deepEqual(input?.visual, [{ type: "traces", traceIds: ["t1", "t2"] }]);
});

test("a card made in a private thread is private to its member; in a shared one, the project's", async () => {
  const { store, calls } = fakeStore();
  await call(await tools(store, false, { ...thread, privateTo: "user-1" }), NOTIFY_TOOL_ID, card);
  await call(await tools(store), NOTIFY_TOOL_ID, card);
  assert.equal(calls[0]?.input.privateTo, "user-1");
  assert.equal(calls[1]?.input.privateTo, null);
});

test("the store's refusal and dedupe update come back to the model", async () => {
  const refused = fakeStore(() => ({ outcome: "refused", reason: "daily_cap", message: "cap" }));
  const capped = await call(await tools(refused.store), NOTIFY_TOOL_ID, card);
  assert.deepEqual(capped, { isError: true, error: "daily_cap", message: "cap" });

  const updated = fakeStore((input) => ({ outcome: "updated", card: cardOf(input) }));
  const result = await call(await tools(updated.store), NOTIFY_TOOL_ID, {
    ...card,
    dedupeKey: "k",
  });
  assert.equal(result.outcome, "updated");
  assert.equal(result.summary, "Updated card: Score refund answers");
});

function cardOf(input: FindingInput): Card {
  return {
    id: "card-1",
    projectId: input.projectId,
    organizationId: input.organizationId,
    agent: "project",
    kind: input.kind,
    status: "open",
    outcome: null,
    severity: input.severity,
    title: input.title,
    summary: input.summary,
    why: input.why ?? null,
    evidence: input.evidence,
    visual: input.visual ?? null,
    action: input.action ?? null,
    dedupeKey: input.dedupeKey ?? null,
    threadId: input.threadId,
    runJobId: input.runJobId,
    findings: 1,
    resolvedBy: null,
    resolvedByName: null,
    resolvedVia: null,
    resolvedAt: null,
    feedback: null,
    failure: null,
    result: null,
    privateTo: input.privateTo ?? null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

test("a run that requires a visual refuses a proposal without one, and takes it with one", async () => {
  const { store, calls } = fakeStore();
  const toolset = await tools(store, true);
  const proposal = {
    ...card,
    operationId: "change_scorer",
    params: { name: "refunds", threshold: 0.7 },
  };
  const refused = await call(toolset, PROPOSE_TOOL_ID, proposal);
  assert.equal(refused.isError, true);
  assert.equal(refused.error, "missing_visual");
  assert.match(refused.message, /trace ids or a widget definition/);
  assert.equal(calls.length, 0);

  const visual = [{ type: "traces", traceIds: ["t1", "t2"] }];
  const made = await call(toolset, PROPOSE_TOOL_ID, { ...proposal, visual });
  assert.equal(made.outcome, "created");
  assert.deepEqual(calls[0]?.input.visual, visual);
});

test("by default a proposal and a notification need no visual", async () => {
  const { store, calls } = fakeStore();
  const toolset = await tools(store);
  const made = await call(toolset, PROPOSE_TOOL_ID, {
    ...card,
    operationId: "change_scorer",
    params: { name: "refunds", threshold: 0.7 },
  });
  assert.equal(made.outcome, "created");
  assert.equal(calls[0]?.input.visual, undefined);
});

test("a run on a code change: each card names the change on its top line and keeps its one dedupe key", async () => {
  const { store, calls } = fakeStore();
  const base = await buildAgentToolset(
    { auth },
    {
      operations: () => [changeScorer, listScorers],
      evalsEnabled: async () => false,
    },
  );
  const toolset = withCardTools(base, {
    thread,
    store,
    limits: { dailyCap: 5, minSeverity: "low" },
    change: { headline: "Push a1b2c3d to main", dedupeKey: "github:change:a1b2c3d" },
  });
  await call(toolset, NOTIFY_TOOL_ID, { ...card, title: "Refund errors since", dedupeKey: "x" });
  await call(toolset, NOTIFY_TOOL_ID, { ...card, title: "Push a1b2c3d to main: errors" });
  assert.deepEqual(
    calls.map(({ input }) => [input.title, input.dedupeKey]),
    [
      ["Push a1b2c3d to main: Refund errors since", "github:change:a1b2c3d"],
      ["Push a1b2c3d to main: errors", "github:change:a1b2c3d"],
    ],
  );
  await call(toolset, NOTIFY_TOOL_ID, { ...card, title: "y".repeat(120) });
  assert.equal(calls[2]?.input.title.length, 120);
  assert.ok(calls[2]?.input.title.startsWith("Push a1b2c3d to main: "));
});

const SHARED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MINE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ELSEWHERE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

async function overviewTools(store: Pick<CardStore, "recordFinding">) {
  const toolset = await tools(store, false, { ...thread, privateTo: "user-1" });
  return withCardTools(toolset, {
    thread: { ...thread, privateTo: "user-1" },
    store,
    limits: { dailyCap: 5, minSeverity: "low" },
    now: () => new Date("2026-11-30T15:30:00Z"),
    // The cards the member has in view, and who sees each.
    replaceable: new Map([
      [SHARED, null],
      [MINE, "user-1"],
    ]),
  });
}

test("an Overview run replaces a card in view: the new card is seen by whoever saw the old one", async () => {
  const { store, calls } = fakeStore();
  const toolset = await overviewTools(store);
  await call(toolset, NOTIFY_TOOL_ID, { ...card, supersedes: [SHARED] });
  await call(toolset, NOTIFY_TOOL_ID, { ...card, supersedes: [MINE] });
  await call(toolset, NOTIFY_TOOL_ID, card);
  assert.equal(calls[0]?.input.privateTo, null, "the replacement of a shared card is shared");
  assert.deepEqual(calls[0]?.input.supersedes, [SHARED]);
  assert.equal(calls[1]?.input.privateTo, "user-1");
  assert.equal(calls[2]?.input.privateTo, "user-1", "a new card is the member's");
});

test("an Overview run replaces only the cards in view, one kind of reader at a time", async () => {
  const { store, calls } = fakeStore();
  const toolset = await overviewTools(store);
  const elsewhere = await call(toolset, NOTIFY_TOOL_ID, { ...card, supersedes: [ELSEWHERE] });
  assert.equal(elsewhere.error, "not_in_view");
  const mixed = await call(toolset, NOTIFY_TOOL_ID, { ...card, supersedes: [SHARED, MINE] });
  assert.equal(mixed.error, "not_in_view");
  assert.equal(calls.length, 0);
});

test("a run with a card cap refuses the card past it", async () => {
  const { store, calls } = fakeStore();
  const toolset = await tools(store);
  const capped = withCardTools(toolset, {
    thread,
    store,
    limits: { dailyCap: 5, minSeverity: "low" },
    maxCards: 2,
  });
  await call(capped, NOTIFY_TOOL_ID, card);
  await call(capped, NOTIFY_TOOL_ID, card);
  const third = await call(capped, NOTIFY_TOOL_ID, card);
  assert.equal(third.error, "run_cap");
  assert.equal(calls.length, 2);
});

test("a chat with the member proposes only: propose_action, and no notify_team", async () => {
  const { store, calls } = fakeStore();
  const toolset = await buildAgentToolset(
    { auth },
    {
      operations: () => [changeScorer, listScorers],
      evalsEnabled: async () => false,
      dispatch: async () => ({ isError: false, data: {} }) as never,
    },
  );
  const chat = withCardTools(toolset, {
    thread: { ...thread, privateTo: "member-1" },
    store,
    limits: { dailyCap: 0, minSeverity: "critical" },
    proposeOnly: true,
    maxCards: 1,
  });
  assert.ok(chat.tools[PROPOSE_TOOL_ID]);
  assert.equal(chat.tools[NOTIFY_TOOL_ID], undefined);
  const made = await call(chat, PROPOSE_TOOL_ID, {
    ...card,
    operationId: "change_scorer",
    params: { name: "refunds", threshold: 0.7 },
  });
  assert.equal(made.outcome, "created");
  const [{ input }] = calls as [(typeof calls)[number]];
  assert.equal(input.privateTo, "member-1", "the member's own card");
  assert.equal(
    (
      await call(chat, PROPOSE_TOOL_ID, {
        ...card,
        operationId: "change_scorer",
        params: { name: "other", threshold: 0.7 },
      })
    ).error,
    "run_cap",
  );
});

test("a member's question is never held back by the project's daily cap or minimum severity", () => {
  const settings = { cardDailyCap: 20, cardMinSeverity: "low" as const };
  assert.deepEqual(cardLimits(settings, { asked: false }), { dailyCap: 20, minSeverity: "low" });
  const asked = cardLimits(settings, { asked: true });
  assert.equal(asked.minSeverity, "info");
  assert.ok(asked.dailyCap > 1_000_000);
});
