import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { INVOKE_TOOL_ID } from "@ratel-ai/sdk";
import type { ToolSet } from "ai";
import { z } from "zod";
import { resolveConfig } from "@/config";
import {
  BUDGET_NEAR_TEXT,
  endInvestigation,
  withInvestigationBudget,
} from "@/lib/agents/routines/system/investigate";
import type { AgentModel, StepResult } from "@/lib/agents/runtime/model";
import { runAgentTurn } from "@/lib/agents/runtime/run";
import { createMemoryThreadStore } from "@/lib/agents/threads/test-support";
import { buildAgentToolset } from "@/lib/agents/tools/toolset";
import { buildProblemsDemo } from "@/lib/console/seed/problems-demo";
import type { ClosedQuestionClient } from "@/lib/contracts/closed-questions";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { issueFindingOperations } from "@/lib/mcp/operations/issue-finding";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import { ch, fromChDateTime, raw } from "@/lib/platform/clickhouse/read-sql";
import type { Organization } from "@/lib/platform/organizations";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  type Db,
  jobDeps,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { chTestRows, seedProblemsDemo } from "@/lib/views/health/clickhouse-test-support";
import { storeSessionIssues } from "@/lib/views/health/session-issues/store";
import { recordAgentFinding } from "./agent-finding";
import { proposeIssue } from "./find";
import {
  INVESTIGATION_AUTHOR,
  type InvestigationAgent,
  listInvestigationTargets,
} from "./investigate";
import { signalSessionEvents } from "./issue-events";
import { JUDGE_JOB, judgeSessionIssuesJob } from "./job";
import { fillEvalGateSeams } from "./register";

/**
 * The faults the live run showed (RC-2085): the agent cites steps by the span id its read tools
 * show; an Agent health issue may name turns instead of steps; a run spends its budget before it
 * records; a sweep stopped on its budget left its proposals pending. Over the session issues demo,
 * with a scripted agent and a fake question engine. No live model is called.
 */

fillEvalGateSeams();

const HOUR = 3_600_000;
const ANCHOR_MS = Date.UTC(2026, 10, 9, 12);
const NOW = new Date(ANCHOR_MS + HOUR);
const demo = buildProblemsDemo({ anchorMs: ANCHOR_MS });
const SHOW_ALL = { ...resolveProblemThresholds({}), minIssueSessions: 1 };
const CONFIG = resolveConfig({ override: { flags: { sessionIssueModel: true } } });
const ORG = { id: "22222222-2222-4222-8222-222222222222" };
const USAGE = { inputTokens: 100, outputTokens: 20, cachedTokens: 0 };

const opened: PGlite[] = [];
after(async () => {
  for (const client of opened) await client.close();
});

/** The demo with its issues stored, the demo's own signals resolved, and a span id on each event. */
async function seeded(): Promise<{ client: PGlite; db: Db }> {
  const { client, db } = await setupDb();
  opened.push(client);
  await seedProblemsDemo(PROJECT_ID, demo.events);
  await computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "scheduled" },
    jobDeps(db, new Date(ANCHOR_MS)),
  );
  await computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "scheduled" },
    jobDeps(db, NOW, [], {
      storeSessionIssues: (_organization, input) =>
        storeSessionIssues({ ...input, thresholds: SHOW_ALL, requireEvidence: false }, db),
    }),
  );
  await client.query(`update trace_signals set status = 'resolved' where project_id = $1`, [
    PROJECT_ID,
  ]);
  // Span ids as the read tools show them: 16 hex.
  await seedProblemsDemo(PROJECT_ID, demo.events, (row) => ({
    ...row,
    spanId: createHash("md5").update(row.id).digest("hex").slice(0, 16),
  }));
  return { client, db };
}

/** Plant one open Agent health issue with this evidence. */
async function plant(
  client: PGlite,
  kind: string,
  evidence: Record<string, unknown>,
  subject = `${kind}-subject`,
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `insert into trace_signals (project_id, kind, subject_kind, subject_key, subject, severity, impact, n,
       metrics, evidence, first_seen_at, last_seen_at)
     values ($1, $2, 'tool', $3, $4, 0.4, 30, 20, '{}', $5, $6, $6) returning id`,
    [
      PROJECT_ID,
      kind,
      subject,
      JSON.stringify({ ids: ["get_order"], entryKind: "tool" }),
      JSON.stringify(evidence),
      NOW.toISOString(),
    ],
  );
  return rows[0]!.id;
}

/**
 * Turns of three steps each, in distinct sessions, over the demo's own events, as the ledger
 * builds them: the session, and its steps' trace events in order.
 */
async function turnsWithSteps(client: PGlite, limit: number) {
  const sessions = await chTestRows<{ session_id: string }>(
    ch`SELECT session_id FROM trace_events FINAL
      WHERE project_id = ${PROJECT_ID} AND session_id IS NOT NULL
      GROUP BY session_id HAVING count() >= 4
      ORDER BY session_id LIMIT ${raw(String(limit))}`,
  );
  const out: Array<{ id: string; session_id: string; events: string[] }> = [];
  for (const { session_id } of sessions) {
    const events = (
      await chTestRows<{ id: string; type: string; at: string }>(
        ch`SELECT id, type, toString(event_time) AS at FROM trace_events FINAL
          WHERE project_id = ${PROJECT_ID} AND session_id = ${session_id}
          ORDER BY event_time, id LIMIT 3`,
      )
    ).map((event) => ({ ...event, at: fromChDateTime(event.at).toISOString() }));
    const { rows } = await client.query<{ id: string }>(
      `insert into trace_turns (project_id, session_id, turn_key, turn_source, lane, status,
         started_at, ended_at, last_received_at)
       values ($1, $2, $3, 'inferred', 'runtime', 'closed', $4, $4, $4) returning id::text as id`,
      [PROJECT_ID, session_id, `inferred:${events[0]!.id}`, events[0]!.at],
    );
    const turnId = rows[0]!.id;
    for (const [i, event] of events.entries())
      await client.query(
        `insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id,
           occurred_at, received_at)
         values ($1, $2, $3, 'invoke', $4, $5, $6, $6)`,
        [turnId, PROJECT_ID, i + 1, event.type, event.id, event.at],
      );
    out.push({ id: turnId, session_id, events: events.map((event) => event.id) });
  }
  return out;
}

const jobDepsFor = (
  db: Db,
  agent: InvestigationAgent,
  over: Parameters<typeof judgeSessionIssuesJob>[1] = {},
): Parameters<typeof judgeSessionIssuesJob>[1] => ({
  db,
  config: CONFIG,
  now: () => NOW,
  organization: async () => ORG,
  allowContent: async () => true,
  agentEnabled: async () => true,
  agent,
  questions: null,
  readsEnabled: async () => false,
  readQuestions: null,
  dailyBudgetUsd: 100,
  ...over,
});

/** A scripted agent whose threads are the memory store's, posted as the routine posts them. */
function storeAgent(store: ReturnType<typeof createMemoryThreadStore>["store"]) {
  const threads: Array<{ threadId: string; runJobId: string; text: string }> = [];
  const agent: InvestigationAgent = {
    available: async () => true,
    allows: async () => true,
    runBudgetUsd: () => 0.5,
    open: async ({ projectId, organizationId, text }) => {
      const posted = await store.postMessage({
        projectId,
        organizationId,
        authorId: INVESTIGATION_AUTHOR,
        authorName: "Session issues",
        text,
      });
      threads.push({ threadId: posted.threadId, runJobId: posted.runJobId ?? "", text });
      return { threadId: posted.threadId };
    },
  };
  return { agent, threads };
}

function operations(db: Db) {
  return issueFindingOperations({
    getOrganization: async () => ({ id: ORG.id }) as Organization,
    enabled: async () => true,
    record: (input, deps) =>
      recordAgentFinding(input, { ...deps, now: NOW, allowContent: async () => true }),
    db: () => db,
    enqueueCheck: async () => undefined,
    propose: proposeIssue,
    allowContent: async () => true,
    now: () => NOW,
  });
}

const agentAuth = (threadId: string): McpAuthContext => ({
  kind: "project-agent",
  projectId: PROJECT_ID,
  organization: null,
  threadId,
});

async function call(operation: McpOperation, threadId: string, params: Record<string, unknown>) {
  const ctx = {
    auth: agentAuth(threadId),
    projectId: PROJECT_ID,
    organizationId: ORG.id,
    logger: console,
  } as unknown as OperationContext;
  return operation.execute(ctx, operation.params.parse(params));
}

const record = (db: Db) =>
  operations(db).find((op) => op.id === "record_issue_finding") as McpOperation;

const finding = (evidence: Array<{ sessionId: string; eventId: string }>) => ({
  verdict: "normal",
  problem: "The agent calls the same two tools in a row on each order.",
  cause: null,
  check: null,
  // Sent with a fix, as the live run's agent did: a `normal` finding stores none.
  fix: { what: "Merge the two calls.", steps: ["Call one tool."] },
  evidence,
  group: "repeated_work",
});

const spanOf = async (client: PGlite, eventId: string) =>
  (
    await chTestRows<{ span_id: string }>(
      ch`SELECT span_id FROM trace_events FINAL WHERE project_id = ${PROJECT_ID} AND id = ${eventId}`,
    )
  )[0]!.span_id;

test("each Agent health evidence shape gives its sessions and events", async () => {
  const { client, db } = await seeded();
  const turns = await turnsWithSteps(client, 4);
  assert.ok(turns.length >= 3, "the demo has turns with steps");
  const [a, b, c] = turns as [(typeof turns)[0], (typeof turns)[0], (typeof turns)[0]];
  const row = (evidence: Record<string, unknown>) => ({ evidence });

  // Turns with the offending step of each (most detectors): the turn's session, its named step first.
  const stepped = await signalSessionEvents(
    PROJECT_ID,
    row({ turnIds: [a.id, b.id], traceEventIds: [a.events[1], b.events[0]] }),
    db,
  );
  assert.deepEqual(
    stepped.map((s) => s.sessionId),
    [...new Set([a.session_id, b.session_id])],
  );
  assert.equal(stepped[0]!.eventIds[0], a.events[1]);
  assert.ok(a.events.every((id) => stepped[0]!.eventIds.includes(id)));

  // Turns with no single step (sequence_chain, workflow_*): every step of each turn.
  const chained = await signalSessionEvents(
    PROJECT_ID,
    row({ turnIds: [c.id, "not-a-turn", randomUUID()], traceEventIds: [null, null, null] }),
    db,
  );
  assert.deepEqual(chained, [{ sessionId: c.session_id, eventIds: c.events }]);

  // Steps with no turn: their sessions.
  const steps = await signalSessionEvents(
    PROJECT_ID,
    row({ turnIds: [], traceEventIds: [b.events[0], randomUUID()] }),
    db,
  );
  assert.deepEqual(steps, [{ sessionId: b.session_id, eventIds: [b.events[0]] }]);

  // Neither (unused_entry, health_drop), or no evidence at all: no session.
  assert.deepEqual(
    await signalSessionEvents(PROJECT_ID, row({ turnIds: [], traceEventIds: [] }), db),
    [],
  );
  assert.deepEqual(await signalSessionEvents(PROJECT_ID, row({}), db), []);

  // A sequence_chain and a workflow_fixed_chain issue that name turns are investigated with sessions.
  const chain = await plant(client, "sequence_chain", {
    turnIds: [c.id],
    traceEventIds: [null],
  });
  const workflow = await plant(client, "workflow_fixed_chain", {
    turnIds: [a.id, b.id],
    traceEventIds: [null, null],
  });
  const targets = await listInvestigationTargets(PROJECT_ID, db);
  const byIssue = new Map(targets.map((t) => [t.issueId, t]));
  assert.deepEqual(byIssue.get(`health:${chain}`)?.sessionIds, [c.session_id]);
  assert.deepEqual(byIssue.get(`health:${workflow}`)?.sessionIds, [
    ...new Set([a.session_id, b.session_id]),
  ]);
});

test("a citation by span id of an event in the issue is kept; one outside the issue is dropped; the first message names the events", async () => {
  const { client, db } = await seeded();
  const [turn, other] = (await turnsWithSteps(client, 2)) as [
    { id: string; session_id: string; events: string[] },
    { id: string; session_id: string; events: string[] },
  ];
  const signalId = await plant(client, "sequence_chain", {
    turnIds: [turn.id],
    traceEventIds: [null],
  });
  const store = createMemoryThreadStore(() => NOW).store;
  const { agent, threads } = storeAgent(store);
  await judgeSessionIssuesJob(
    PROJECT_ID,
    jobDepsFor(db, agent, { allowContent: async () => false }),
  );
  const thread = threads.find((t) => t.text.includes(`health:${signalId}`));
  assert.ok(thread, "the turn-based issue is investigated");
  // Its sessions and events are in the first message: the run need not search for them.
  assert.match(thread.text, new RegExp(`session ${turn.session_id}: ${turn.events[0]}`));
  assert.match(thread.text, /small budget/);

  // A step outside the issue: in another turn, or in another session.
  const outside = await chTestRows<{ id: string; session_id: string }>(
    ch`SELECT id, session_id FROM trace_events FINAL
      WHERE project_id = ${PROJECT_ID} AND session_id = ${turn.session_id}
        AND id NOT IN ${turn.events} ORDER BY event_time, id LIMIT 1`,
  );
  const result = await call(record(db), thread.threadId, {
    ...finding([
      { sessionId: turn.session_id, eventId: await spanOf(client, turn.events[0]!) },
      {
        sessionId: turn.session_id,
        eventId: (await spanOf(client, turn.events[1]!)).toUpperCase(),
      },
      ...(outside[0]
        ? [{ sessionId: turn.session_id, eventId: await spanOf(client, outside[0].id) }]
        : []),
      { sessionId: other.session_id, eventId: await spanOf(client, other.events[0]!) },
      { sessionId: turn.session_id, eventId: "0000000000000000" },
    ]),
  });
  const data = result.data as { verdict: string; cited: number; dropped: number };
  assert.equal(data.verdict, "normal", "the verdict stands on its span-id citations");
  assert.equal(data.cited, 2);
  assert.equal(data.dropped, outside[0] ? 3 : 2);
  const { rows } = await client.query<{
    verdict: string;
    citations: Array<{ eventId: string }>;
    fix: unknown;
  }>(`select verdict, citations, fix from session_issue_findings where signal_id = $1`, [signalId]);
  assert.equal(rows[0]?.verdict, "normal");
  assert.equal(rows[0]?.fix, null, "a normal finding stores no fix");
  // Stored by event id, as every other citation.
  assert.deepEqual(
    rows[0]?.citations.map((c) => c.eventId),
    [turn.events[0], turn.events[1]],
  );
});

/** A read tool the scripted agent spends its steps on. */
const readSession = defineOperation({
  id: "read_session_stub",
  domain: "observability",
  title: "Read a session",
  description: "Read one session's steps.",
  scope: "project",
  mutates: false,
  params: z.object({ sessionId: z.string() }),
  async execute() {
    return { data: { steps: 3 } };
  },
});

function invokeStep(
  tools: ToolSet,
  toolId: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  return (
    tools[INVOKE_TOOL_ID]?.execute?.(
      { toolId, args },
      { toolCallId: randomUUID(), messages: [], context: {} },
    ) ?? Promise.resolve(null)
  );
}

/**
 * The live run's agent: it reads a session each step and records only when a tool result says
 * the budget is near. Each step costs $0.08; the run's worst-case estimate is $0.10 a step.
 */
function spendingAgent(citation: { sessionId: string; eventId: string }) {
  let warned = false;
  let recorded: unknown = null;
  const model: AgentModel = {
    async step({ tools }): Promise<StepResult> {
      if (recorded) {
        return {
          text: "Recorded.",
          toolCalls: [],
          responseMessages: [{ role: "assistant", content: "Recorded." }],
          finished: true,
          usage: USAGE,
        };
      }
      const toolId = warned ? "record_issue_finding" : "read_session_stub";
      const args = warned ? finding([citation]) : { sessionId: citation.sessionId };
      const output = await invokeStep(tools, toolId, args);
      if (warned) recorded = output;
      if (JSON.stringify(output).includes(BUDGET_NEAR_TEXT)) warned = true;
      return {
        text: "",
        toolCalls: [{ toolCallId: "c", toolName: INVOKE_TOOL_ID, input: { toolId, args }, output }],
        responseMessages: [{ role: "assistant", content: `called ${toolId}` }],
        finished: false,
        usage: USAGE,
      };
    },
    async decide() {
      return { decision: "queue", usage: USAGE };
    },
  };
  return { model, recorded: () => recorded };
}

test("a scripted agent that spends to its budget still records its finding; without the note it is stopped unclear", async () => {
  const { client, db } = await seeded();
  const turns = await turnsWithSteps(client, 2);
  const [first, second] = turns as [(typeof turns)[0], (typeof turns)[0]];
  const chainA = await plant(
    client,
    "sequence_chain",
    { turnIds: [first.id], traceEventIds: [null] },
    "a",
  );
  const chainB = await plant(
    client,
    "sequence_chain",
    { turnIds: [second.id], traceEventIds: [null] },
    "b",
  );
  const memory = createMemoryThreadStore(() => NOW);
  const { agent, threads } = storeAgent(memory.store);
  await judgeSessionIssuesJob(
    PROJECT_ID,
    jobDepsFor(db, agent, { allowContent: async () => false }),
  );

  const run = async (signalId: string, turn: typeof first, warn: boolean) => {
    const thread = threads.find((t) => t.text.includes(`health:${signalId}`));
    assert.ok(thread);
    const citation = { sessionId: turn.session_id, eventId: await spanOf(client, turn.events[0]!) };
    const scripted = spendingAgent(citation);
    const budgetUsd = 0.5;
    const maxSteps = 30;
    const spend = async (threadId: string) => {
      const costs = memory.usage.filter((u) => u.threadId === threadId).map((u) => u.costUsd);
      return {
        spentUsd: costs.reduce((sum, usd) => sum + usd, 0),
        maxCallUsd: Math.max(0, ...costs),
        calls: costs.length,
      };
    };
    const summary = await runAgentTurn(
      { id: thread.runJobId, projectId: PROJECT_ID, payload: { threadId: thread.threadId } },
      {
        store: memory.store,
        model: scripted.model,
        models: { cheap: "cheap", strong: "strong" },
        budgetUsd,
        maxSteps,
        // A real step costs $0.08; the estimate before it, priced on the whole output cap, $0.10.
        price: (_model, usage) => (usage.outputTokens > 1_000 ? 0.1 : 0.08),
        track: (_model, work) => work(),
        traceId: () => undefined,
        toolset: async (t) => {
          const base = await buildAgentToolset(
            { auth: agentAuth(t.id) },
            {
              operations: () => [readSession, record(db)],
              evalsEnabled: async () => false,
            },
          );
          return warn
            ? withInvestigationBudget(base, { threadId: t.id, budgetUsd, maxSteps, spend })
            : base;
        },
        onFinish: async (t) => {
          await endInvestigation(t.id, db);
        },
      },
    );
    const { rows } = await client.query<{ verdict: string; source: string }>(
      `select verdict, source from session_issue_findings where signal_id = $1`,
      [signalId],
    );
    return { summary, rows, recorded: scripted.recorded() };
  };

  // Without the note, the run spends its budget on reads and ends with nothing recorded.
  const blind = await run(chainB, second, false);
  assert.equal(blind.summary.status, "stopped");
  assert.equal(blind.recorded, null);
  assert.deepEqual(
    blind.rows.map((r) => r.verdict),
    ["unclear"],
  );

  // With it, the run is told before its budget ends, and its finding is stored.
  const told = await run(chainA, first, true);
  assert.ok(told.recorded, "the run recorded");
  assert.ok(told.summary.costUsd <= 0.5);
  assert.deepEqual(
    told.rows.map((r) => [r.verdict, r.source]),
    [["normal", "agent"]],
  );
});

test("a sweep stopped on its budget leaves no proposal pending", async () => {
  const { client, db } = await seeded();
  const memory = createMemoryThreadStore(() => NOW);
  const { agent, threads } = storeAgent(memory.store);
  const opened = await judgeSessionIssuesJob(PROJECT_ID, jobDepsFor(db, agent));
  assert.equal(opened.sweep?.status, "opened");
  const sweep = threads.find((t) => t.text.startsWith("Find session issues"));
  assert.ok(sweep);
  const failed = await chTestRows<{ session_id: string }>(
    ch`SELECT DISTINCT session_id FROM trace_events FINAL
      WHERE project_id = ${PROJECT_ID} AND tool_id = 'get_order' AND type LIKE '%error%'
      ORDER BY session_id LIMIT 3`,
  );
  const propose = operations(db).find((op) => op.id === "propose_session_issue") as McpOperation;
  const ask = (question: string) =>
    call(propose, sweep.threadId, {
      title: "Order lookups fail",
      problem: "The agent cannot read the order it was asked about.",
      question,
      exampleSessions: failed.map((row) => row.session_id),
      group: "errors",
    });
  await ask("Did a lookup of an order fail in this run?");
  await ask("Did the agent apologize to the user twice?");
  // The checks queued while the sweep ran are gone (run, or never drained).
  await client.query(`delete from jobs where kind = $1`, [JUDGE_JOB]);

  // The sweep's run stops on its budget: its end queues the count over the runs.
  assert.equal(await endInvestigation(sweep.threadId, db), "sweep");
  const { rows: queued } = await client.query<{ payload: { checksOnly?: boolean } }>(
    `select payload from jobs where kind = $1 and status = 'queued'`,
    [JUDGE_JOB],
  );
  assert.deepEqual(
    queued.map((j) => j.payload.checksOnly),
    [true],
  );
  const questions: ClosedQuestionClient = {
    model: "fake-engine",
    async decide() {
      throw new Error("asked in batches");
    },
    async decideBatch(requests) {
      return {
        answers: requests.map((request) =>
          request.questions.map((question) => ({
            id: question.id,
            answer:
              question.instructions.includes("lookup of an order") &&
              /"tool":"get_order","outcome":"error"/.test(request.content)
                ? "yes"
                : "no",
            probability: 0.9,
            reasoned: false,
          })),
        ),
        inputTokens: 100 * requests.length,
        outputTokens: 0,
      };
    },
  };
  await judgeSessionIssuesJob(
    PROJECT_ID,
    jobDepsFor(db, agent, { checksOnly: true, readQuestions: questions }),
  );
  const { rows } = await client.query<{ status: string }>(
    `select status from session_issue_proposals where project_id = $1 order by created_at, id`,
    [PROJECT_ID],
  );
  assert.equal(rows.length, 2);
  assert.ok(
    rows.every((row) => row.status === "stored" || row.status === "rejected"),
    rows.map((r) => r.status).join(", "),
  );

  // A sweep that left nothing pending queues nothing.
  await client.query(`delete from jobs where kind = $1`, [JUDGE_JOB]);
  const second = await judgeSessionIssuesJob(PROJECT_ID, jobDepsFor(db, agent));
  const next = threads.filter((t) => t.text.startsWith("Find session issues")).at(-1);
  if (second.sweep?.status === "opened" && next && next.threadId !== sweep.threadId) {
    await endInvestigation(next.threadId, db);
    const { rows: none } = await client.query(`select id from jobs where kind = $1`, [JUDGE_JOB]);
    assert.equal(none.length, 0);
  }
});
