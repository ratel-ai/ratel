import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelMessage, ToolSet } from "ai";
import { z } from "zod";
import type { FindingInput } from "@/lib/agents/cards/store";
import type { SweepDigest } from "@/lib/agents/routines/system/sweep";
import { sweepTriage } from "@/lib/agents/routines/system/sweep";
import { createMemoryThreadStore } from "@/lib/agents/threads/test-support";
import { messageText } from "@/lib/agents/threads/types";
import { PROPOSE_TOOL_ID, withCardTools } from "@/lib/agents/tools/cards";
import { buildAgentToolset } from "@/lib/agents/tools/toolset";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { defineOperation } from "@/lib/mcp/registry";
import type { AgentModel, StepResult } from "./model";
import { type RunDeps, type RunTriage, runAgentTurn } from "./run";

/**
 * A routine's triage (spec 6.3): quiet with no model call, the cheap model's NO_ACTION, or its
 * INVESTIGATE and then the strong model; the trace sweep on a digest with an error cluster makes a
 * proposal card with a visual, and on a healthy digest makes none.
 */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const CHEAP = "claude-haiku-5-5";
const STRONG = "claude-sonnet-5-5";
const USAGE = { inputTokens: 100, outputTokens: 20, cachedTokens: 0 };
const auth: McpAuthContext = {
  kind: "project-agent",
  projectId: PROJECT,
  organization: { id: ORG, slug: "acme", effectivePlan: "free" },
};

const changeScorer = defineOperation({
  id: "change_scorer",
  domain: "writes",
  title: "Change scorer",
  description: "Create or change a scorer of the project.",
  scope: "project",
  mutates: true,
  contentAccess: "none",
  params: z.object({ name: z.string() }),
  async execute() {
    return { data: { ok: true } };
  },
});

type Step = (input: {
  model: string;
  messages: ModelMessage[];
  tools: ToolSet;
}) => Promise<StepResult>;

function model(steps: Step[]) {
  const calls: string[] = [];
  const agentModel: AgentModel = {
    async step(input) {
      calls.push(input.model);
      const next = steps.shift();
      if (!next) throw new Error("no more steps");
      return next(input);
    },
    async decide() {
      return { decision: "queue", usage: USAGE };
    },
  };
  return { agentModel, calls };
}

const say =
  (text: string): Step =>
  async () => ({
    text,
    toolCalls: [],
    responseMessages: [{ role: "assistant", content: text }],
    finished: true,
    usage: USAGE,
  });

/** The strong model proposes a scorer, with the cluster's traces as the visual. */
const propose: Step = async ({ tools }) => {
  const input = {
    operationId: "change_scorer",
    params: { name: "Refund calls succeed" },
    title: "Score refund calls",
    summary: "9 of 12 refund_order traces failed in the last 24 hours. No scorer covers them.",
    severity: "high",
    evidence: [{ label: "Failing refund_order traces", value: "9 of 12" }],
    visual: [{ type: "traces", traceIds: ["t1", "t2", "t3"] }],
    dedupeKey: "sweep:refund_order:errors",
  };
  const output = await tools[PROPOSE_TOOL_ID]?.execute?.(input, {
    toolCallId: "c1",
    messages: [],
    context: {},
  });
  return {
    text: "",
    toolCalls: [{ toolCallId: "c1", toolName: PROPOSE_TOOL_ID, input, output }],
    responseMessages: [{ role: "assistant", content: "proposed" }],
    finished: false,
    usage: USAGE,
  };
};

async function run(agentModel: AgentModel, triage: RunTriage | null, budgetUsd = 10) {
  const memory = createMemoryThreadStore();
  const findings: FindingInput[] = [];
  const outcomes: Parameters<NonNullable<RunDeps["onFinish"]>>[1][] = [];
  const deps: RunDeps = {
    onFinish: async (_thread, outcome) => {
      outcomes.push(outcome);
    },
    store: memory.store,
    model: agentModel,
    toolset: async (thread) =>
      withCardTools(
        await buildAgentToolset(
          { auth },
          { operations: () => [changeScorer], evalsEnabled: async () => false },
        ),
        {
          thread,
          store: {
            recordFinding: async (finding) => {
              findings.push(finding);
              return {
                outcome: "created",
                card: { id: "card-1", status: "open", title: finding.title },
              } as never;
            },
          },
          limits: { dailyCap: 20, minSeverity: "low" },
        },
      ),
    models: { cheap: CHEAP, strong: STRONG },
    budgetUsd,
    maxSteps: 8,
    price: () => 0.01,
    track: (_model, call) => call(),
    traceId: () => "trace-1",
    triage: async () => triage,
  };
  const posted = await memory.store.postMessage({
    projectId: PROJECT,
    organizationId: ORG,
    authorId: "routine",
    text: "Run of the routine Trace sweep.",
  });
  const summary = await runAgentTurn(
    { id: posted.runJobId ?? "", projectId: PROJECT, payload: { threadId: posted.threadId } },
    deps,
  );
  const messages = await memory.store.listMessages(posted.threadId);
  return { summary, findings, messages, usage: memory.usage, outcomes };
}

const digest = (over: Partial<SweepDigest> = {}): SweepDigest => ({
  from: new Date("2026-11-29T12:00:00Z"),
  to: new Date("2026-11-30T12:00:00Z"),
  current: { traces: 52, errors: 9, p95Ms: 900, costUsd: 0.52 },
  previous: { traces: 40, errors: 0, p95Ms: 850, costUsd: 0.4 },
  clusters: [
    {
      tool: "refund_order",
      traces: 12,
      errors: 9,
      previousTraces: 0,
      previousErrors: 0,
      sampleTraceIds: ["t1", "t2", "t3"],
    },
  ],
  ...over,
});

test("the sweep on healthy traces: no model call and no card", async () => {
  const { agentModel, calls } = model([]);
  const healthy = sweepTriage(
    digest({ current: { traces: 40, errors: 0, p95Ms: 850, costUsd: 0.4 }, clusters: [] }),
  );
  const { summary, findings, messages } = await run(agentModel, healthy);
  assert.equal(summary.status, "idle");
  assert.equal(summary.modelCalls, 0);
  assert.deepEqual(calls, []);
  assert.deepEqual(findings, []);
  assert.match(messageText(messages.at(-1) ?? { parts: [] }), /^All is well/);
});

test("the sweep on an error cluster: cheap triage, then the strong model proposes a card with a visual", async () => {
  const { agentModel, calls } = model([
    say("INVESTIGATE: the refund_order cluster, 9 of 12 failed."),
    propose,
    say("I proposed a scorer for refund calls."),
  ]);
  const { summary, findings, outcomes } = await run(agentModel, sweepTriage(digest()));
  assert.equal(summary.status, "idle");
  assert.deepEqual(calls, [CHEAP, STRONG, STRONG]);
  assert.deepEqual(outcomes, [{ status: "idle", answer: "I proposed a scorer for refund calls." }]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, "proposal");
  assert.deepEqual(findings[0].visual, [{ type: "traces", traceIds: ["t1", "t2", "t3"] }]);
  assert.equal(findings[0].action?.operationId, "change_scorer");
});

test("the triage answers NO_ACTION: the run ends with its reason, no strong call", async () => {
  const { agentModel, calls } = model([say("NO_ACTION: the alert recovered in the same window.")]);
  const { summary, findings, messages, outcomes } = await run(agentModel, { system: "triage" });
  assert.equal(summary.status, "idle");
  assert.deepEqual(calls, [CHEAP]);
  // The end says the triage ended it: its answer is the reason, not a finding.
  assert.deepEqual(outcomes, [
    { status: "idle", answer: "the alert recovered in the same window.", triaged: true },
  ]);
  assert.deepEqual(findings, []);
  assert.equal(
    messageText(messages.at(-1) ?? { parts: [] }),
    "the alert recovered in the same window.",
  );
});

test("the triage counts in the budget: a run at its budget stops before the strong model", async () => {
  const { agentModel, calls } = model([say("INVESTIGATE: maybe."), say("never")]);
  const { summary } = await run(agentModel, { system: "triage" }, 0.01);
  assert.equal(summary.status, "stopped");
  assert.deepEqual(calls, [CHEAP]);
  assert.ok(summary.costUsd <= 0.01);
});

test("a triage that decides by itself: the strong model starts with no triage call, and reads the rules", async () => {
  const seen: string[] = [];
  const { agentModel, calls } = model([
    async ({ messages }) => {
      seen.push(...messages.map(({ content }) => String(content)));
      return say("Done.")({ model: STRONG, messages, tools: {} });
    },
  ]);
  const { summary } = await run(agentModel, {
    system: "triage",
    investigate: "search_orders fails in 17% of its calls.",
    rules: "Make a card for a known fix.",
  });
  assert.equal(summary.status, "idle");
  assert.deepEqual(calls, [STRONG]);
  assert.ok(seen.some((text) => text.includes("search_orders fails in 17%")));
  assert.match(seen.at(-1) ?? "", /^Investigate now/);
  assert.match(seen.at(-1) ?? "", /Make a card for a known fix\.$/);
});

test("the triage's `done` runs when the run ends by itself, not when it stops or fails", async () => {
  let done = 0;
  const triage: RunTriage = {
    system: "triage",
    investigate: "x",
    done: async () => {
      done += 1;
    },
  };
  await run(model([say("Done.")]).agentModel, triage);
  assert.equal(done, 1);
  await run(model([say("never")]).agentModel, triage, 0.001);
  await assert.rejects(run(model([]).agentModel, triage));
  assert.equal(done, 1);
});
