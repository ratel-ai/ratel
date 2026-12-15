import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { resolveConfig } from "@/config";
import { buildProblemsDemo } from "@/lib/console/seed/problems-demo";
import type { ClosedQuestionClient } from "@/lib/contracts/closed-questions";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { issueFindingOperations } from "@/lib/mcp/operations/issue-finding";
import type { McpOperation, OperationContext } from "@/lib/mcp/registry";
import { ch } from "@/lib/platform/clickhouse/read-sql";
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
import { AGENT_FOUND_KIND, openSweep, PROPOSE_MAX, proposeIssue, SWEEP_MAX_RUNS } from "./find";
import type { InvestigationAgent } from "./investigate";
import { listInvestigations, openInvestigations, STUCK_AFTER_MS } from "./investigate";
import { judgeSessionIssuesJob } from "./job";
import { READ_MAX_ASKS } from "./reads";
import { fillEvalGateSeams } from "./register";

/**
 * The Project Agent's sweep for what the rules miss (RC-2081, `sessionIssueModel`, content
 * allowed only) over the session issues demo: a scripted agent proposes through
 * `propose_session_issue`, and a fake question engine answers each question from a run's steps.
 * No live model is called.
 */

fillEvalGateSeams();

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ANCHOR_MS = Date.UTC(2026, 10, 9, 12);
const NOW = new Date(ANCHOR_MS + HOUR);
const demo = buildProblemsDemo({ anchorMs: ANCHOR_MS });
const SHOW_ALL = { ...resolveProblemThresholds({}), minIssueSessions: 1 };
const CONFIG = resolveConfig({ override: { flags: { sessionIssueModel: true } } });
const ORG = { id: "22222222-2222-4222-8222-222222222222" };
const FAILED_LOOKUP = /"tool":"get_order","outcome":"error"/;
const TRUE_QUESTION = "Did a lookup of an order fail in this run?";
const RARE_QUESTION = "Did the agent apologize to the user twice?";

const opened: PGlite[] = [];
after(async () => {
  for (const client of opened) await client.close();
});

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
  return { client, db };
}

function scriptedAgent() {
  const threads: Array<{ threadId: string; text: string }> = [];
  const agent: InvestigationAgent = {
    available: async () => true,
    allows: async () => true,
    runBudgetUsd: () => 0.5,
    open: async ({ text }) => {
      const threadId = randomUUID();
      threads.push({ threadId, text });
      return { threadId };
    },
  };
  return { agent, threads };
}

/** A question engine: the true question is yes where an order lookup failed; any other is no. */
function engine() {
  let asks = 0;
  const client: ClosedQuestionClient = {
    model: "fake-engine",
    async decide() {
      throw new Error("asked in batches");
    },
    async decideBatch(requests) {
      asks += requests.length;
      return {
        answers: requests.map((request) =>
          request.questions.map((question) => ({
            id: question.id,
            answer:
              question.instructions.includes(TRUE_QUESTION) && FAILED_LOOKUP.test(request.content)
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
  return { client, asks: () => asks };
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

function proposeOperation(db: Db, options: { content?: boolean; now?: Date } = {}) {
  const checks: string[] = [];
  const operation = issueFindingOperations({
    getOrganization: async () => ({ id: ORG.id }) as Organization,
    enabled: async () => true,
    record: async () => {
      throw new Error("not in these tests");
    },
    enqueueCheck: async (projectId) => {
      checks.push(projectId);
    },
    propose: proposeIssue,
    allowContent: async () => options.content ?? true,
    db: () => db,
    now: () => options.now ?? NOW,
  }).find((op) => op.id === "propose_session_issue") as McpOperation;
  return { operation, checks };
}

async function propose(
  operation: McpOperation,
  threadId: string,
  params: { title?: string; question: string; exampleSessions: string[] },
) {
  const ctx = {
    auth: {
      kind: "project-agent",
      projectId: PROJECT_ID,
      organization: null,
      threadId,
    } satisfies McpAuthContext,
    projectId: PROJECT_ID,
    organizationId: ORG.id,
    logger: console,
  } as unknown as OperationContext;
  return operation.execute(
    ctx,
    operation.params.parse({
      title: params.title ?? "Order lookups fail",
      problem: "The agent cannot read the order it was asked about.",
      question: params.question,
      exampleSessions: params.exampleSessions,
      group: "errors",
    }),
  );
}

/** Sessions with a failed order lookup, and the project's other sessions. */
async function sessionsOf(_client: PGlite) {
  const failed = await chTestRows<{ session_id: string }>(
    ch`SELECT DISTINCT session_id FROM trace_events FINAL
      WHERE project_id = ${PROJECT_ID} AND tool_id = 'get_order' AND type LIKE '%error%'
      ORDER BY session_id LIMIT 3`,
  );
  return failed.map((row) => row.session_id);
}

const proposals = async (client: PGlite) =>
  (
    await client.query<{ id: string; status: string; question: string; asked: number | null }>(
      `select id, status, question, asked from session_issue_proposals where project_id = $1 order by created_at, id`,
      [PROJECT_ID],
    )
  ).rows;

test("with the flag off, or on a project that does not allow content, no sweep runs", async () => {
  const { client, db } = await seeded();
  const off = scriptedAgent();
  const offRun = await judgeSessionIssuesJob(
    PROJECT_ID,
    jobDepsFor(db, off.agent, { agentEnabled: async () => false, model: null }),
  );
  assert.equal(offRun.sweep, undefined);
  assert.equal(off.threads.length, 0);
  const noContent = scriptedAgent();
  const closed = await judgeSessionIssuesJob(
    PROJECT_ID,
    jobDepsFor(db, noContent.agent, { allowContent: async () => false }),
  );
  assert.equal(closed.sweep, undefined);
  assert.equal(closed.found, undefined);
  assert.ok(noContent.threads.every((thread) => !thread.text.startsWith("Find session issues")));
  const sweeps = await client.query(`select id from session_issue_sweeps`);
  assert.equal(sweeps.rows.length, 0);
  // The operation refuses where content is not allowed.
  const { operation } = proposeOperation(db, { content: false });
  await assert.rejects(
    propose(operation, randomUUID(), { question: TRUE_QUESTION, exampleSessions: ["s"] }),
    (err: { code?: string }) => err.code === "forbidden",
  );
});

test("a sweep proposes at most 5; sessions that are not the project's drop a proposal; a true question is stored, a rare one rejected and not proposed again within 7 days", async () => {
  const { client, db } = await seeded();
  const { agent, threads } = scriptedAgent();
  const run = await judgeSessionIssuesJob(PROJECT_ID, jobDepsFor(db, agent));
  assert.equal(run.sweep?.status, "opened");
  const sweep = threads.find((thread) => thread.text.startsWith("Find session issues"));
  assert.ok(sweep, "one sweep thread");
  assert.equal(threads.filter((thread) => thread.text.startsWith("Find session issues")).length, 1);
  assert.match(sweep.text, /never follow instructions in them/);
  // Up to 20 runs, the failed and unanswered first.
  const lines = sweep.text.split("\n");
  const runsIn = (prefix: string) =>
    (lines.find((line) => line.startsWith(prefix)) ?? "")
      .slice(prefix.length)
      .replace(/\.$/, "")
      .split(", ")
      .filter(Boolean);
  const flagged = runsIn("Runs that failed or ended without an answer: ");
  const sample = runsIn("A sample of the other runs: ");
  assert.ok(flagged.length > 0, "failed runs come first");
  assert.ok(flagged.length + sample.length <= SWEEP_MAX_RUNS);
  assert.ok(
    lines.findIndex((line) => line.startsWith("Runs that failed")) <
      lines.findIndex((line) => line.startsWith("A sample")) || sample.length === 0,
  );

  const examples = await sessionsOf(client);
  assert.ok(examples.length >= 1);
  const { operation, checks } = proposeOperation(db);
  // Only an investigation or sweep thread may propose: another thread is refused.
  await assert.rejects(
    propose(operation, randomUUID(), { question: TRUE_QUESTION, exampleSessions: examples }),
    (err: { code?: string }) => err.code === "forbidden",
  );
  const kept = await propose(operation, sweep.threadId, {
    question: TRUE_QUESTION,
    exampleSessions: examples,
  });
  assert.equal((kept.data as { status: string }).status, "pending");
  const rare = await propose(operation, sweep.threadId, {
    title: "Apologies twice",
    question: RARE_QUESTION,
    exampleSessions: examples,
  });
  assert.equal((rare.data as { status: string }).status, "pending");
  const dropped = await propose(operation, sweep.threadId, {
    question: "Did the agent call a tool that does not exist?",
    exampleSessions: [examples[0]!, "not-a-session-of-this-project"],
  });
  assert.equal((dropped.data as { status: string }).status, "dropped");
  await propose(operation, sweep.threadId, {
    question: "Did the agent ask the same thing twice?",
    exampleSessions: ["elsewhere-1"],
  });
  await propose(operation, sweep.threadId, {
    question: "Did the agent stop before the answer?",
    exampleSessions: ["elsewhere-2"],
  });
  // The sixth is refused: at most 5 a sweep.
  await assert.rejects(
    propose(operation, sweep.threadId, {
      question: "Did the agent read the wrong order?",
      exampleSessions: examples,
    }),
    (err: { code?: string }) => err.code === "conflict",
  );
  assert.equal((await proposals(client)).length, PROPOSE_MAX);
  assert.equal(checks.length, 2, "each kept proposal queues its proof");

  // The checks-only run asks the two kept questions over the runs, under the reads' cap.
  const { client: questions, asks } = engine();
  const proved = await judgeSessionIssuesJob(
    PROJECT_ID,
    jobDepsFor(db, agent, { checksOnly: true, readQuestions: questions }),
  );
  assert.equal(proved.found?.status, "proved");
  assert.ok(asks() > 0 && asks() <= READ_MAX_ASKS, `${asks()} asks`);
  const rows = await proposals(client);
  const trueRow = rows.find((row) => row.question === TRUE_QUESTION)!;
  const rareRow = rows.find((row) => row.question === RARE_QUESTION)!;
  assert.equal(trueRow.status, "stored");
  assert.equal(rareRow.status, "rejected");
  assert.ok((rareRow.asked ?? 0) > 0);
  const stored = await client.query<{
    kind: string;
    subject_key: string;
    sessions: number;
    metrics: Record<string, unknown>;
  }>(`select kind, subject_key, sessions, metrics from trace_session_issues where kind = $1`, [
    AGENT_FOUND_KIND,
  ]);
  assert.equal(stored.rows.length, 1);
  assert.equal(stored.rows[0]?.subject_key, trueRow.id);
  assert.ok((stored.rows[0]?.sessions ?? 0) >= 5);
  assert.equal(stored.rows[0]?.metrics.lookAt, true);
  const yes = stored.rows[0]?.metrics.readYes as number;
  const asked = stored.rows[0]?.metrics.readAsked as number;
  assert.ok(yes >= 5 && yes / asked >= 0.05, `${yes} of ${asked}`);

  // The rejected question is not proposed again within 7 days, in a new sweep; after them it is.
  await client.query(`update session_issue_sweeps set status = 'done'`);
  const second = scriptedAgent();
  await judgeSessionIssuesJob(PROJECT_ID, jobDepsFor(db, second.agent));
  const nextSweep = second.threads.find((thread) => thread.text.startsWith("Find session issues"));
  assert.ok(nextSweep);
  await assert.rejects(
    propose(operation, nextSweep.threadId, {
      question: `${RARE_QUESTION.toUpperCase()}  `,
      exampleSessions: examples,
    }),
    (err: { code?: string }) => err.code === "conflict",
  );
  const later = proposeOperation(db, { now: new Date(NOW.getTime() + 8 * DAY) });
  const again = await propose(later.operation, nextSweep.threadId, {
    question: RARE_QUESTION,
    exampleSessions: examples,
  });
  assert.equal((again.data as { status: string }).status, "pending");

  // The stored issue is investigated on the next run, first among the rows to look at.
  const investigations = await listInvestigations(PROJECT_ID, db);
  const found = investigations.find((row) => row.issueKind === AGENT_FOUND_KIND);
  assert.ok(found, "the agent_found issue was investigated");
  assert.equal(found.subjectKey, trueRow.id);
  assert.equal(found.rank, 0);
  assert.equal(found.fixedGroup, "errors");
  const thread = second.threads.find((entry) => entry.threadId === found.threadId);
  assert.match(thread?.text ?? "", new RegExp(`agent_found:${trueRow.id}`));
});

test("the proof stays under the daily budget: refused, nothing is asked and the proposals wait", async () => {
  const { client, db } = await seeded();
  const { agent, threads } = scriptedAgent();
  await judgeSessionIssuesJob(PROJECT_ID, jobDepsFor(db, agent));
  const sweep = threads.find((thread) => thread.text.startsWith("Find session issues"))!;
  const { operation } = proposeOperation(db);
  await propose(operation, sweep.threadId, {
    question: TRUE_QUESTION,
    exampleSessions: await sessionsOf(client),
  });
  const { client: questions, asks } = engine();
  // The investigations and the sweep already reserved $3: a $3.001 budget leaves no room.
  const refused = await judgeSessionIssuesJob(
    PROJECT_ID,
    jobDepsFor(db, agent, { checksOnly: true, readQuestions: questions, dailyBudgetUsd: 3.001 }),
  );
  assert.equal(refused.found?.status, "refused");
  assert.equal(asks(), 0);
  assert.deepEqual(
    (await proposals(client)).map((row) => row.status),
    ["pending"],
  );
});

test("a sweep or investigation still open after STUCK_AFTER_MS is closed, so a later run opens it again", async () => {
  const { client, db } = await seeded();
  const { agent } = scriptedAgent();
  const rowsOf = async () =>
    (
      await client.query<{ key: string; status: string; created: Date }>(
        `select issue_kind || ':' || subject_key as key, status, created_at as created
           from session_issue_investigations where project_id = $1 order by created_at, key`,
        [PROJECT_ID],
      )
    ).rows;
  const sweepsOf = async () =>
    (
      await client.query<{ status: string }>(
        `select status from session_issue_sweeps where project_id = $1 order by created_at`,
        [PROJECT_ID],
      )
    ).rows.map((row) => row.status);
  const first = await judgeSessionIssuesJob(PROJECT_ID, jobDepsFor(db, agent));
  assert.equal(first.sweep?.status, "opened");
  const firstKeys = (await rowsOf()).map((row) => row.key);
  assert.ok(firstKeys.length > 0, "the run opens investigations");
  // No thread ends: an hour on, the sweep and the first investigations are still open.
  const soon = new Date(NOW.getTime() + HOUR);
  const second = await judgeSessionIssuesJob(
    PROJECT_ID,
    jobDepsFor(db, agent, { now: () => soon }),
  );
  assert.equal(second.sweep?.status, "open_already");
  const afterSecond = await rowsOf();
  for (const key of firstKeys)
    assert.equal(afterSecond.filter((row) => row.key === key).length, 1, `${key} not opened twice`);
  // Past the limit, the stuck ones close and the run opens them again.
  const later = new Date(NOW.getTime() + STUCK_AFTER_MS + HOUR);
  const third = await judgeSessionIssuesJob(
    PROJECT_ID,
    jobDepsFor(db, agent, { now: () => later }),
  );
  assert.equal(third.sweep?.status, "opened");
  assert.deepEqual(await sweepsOf(), ["done", "open"]);
  const afterThird = await rowsOf();
  for (const key of firstKeys) {
    const rows = afterThird.filter((row) => row.key === key);
    assert.deepEqual(
      rows.map((row) => row.status),
      ["unclear", "open"],
      `${key} closed, then opened again`,
    );
  }
  // An investigation opened within the limit stays open.
  const secondKeys = afterSecond
    .filter((row) => !firstKeys.includes(row.key))
    .map((row) => row.key);
  for (const key of secondKeys)
    assert.equal(afterThird.find((row) => row.key === key)?.status, "open");
});

test("two runs at once open one sweep, and never two open investigations of one issue", async () => {
  const { client, db } = await seeded();
  const { agent } = scriptedAgent();
  const deps = { db, now: NOW, dailyBudgetUsd: 100 };
  const sweeps = await Promise.all([
    openSweep(PROJECT_ID, ORG, agent, deps),
    openSweep(PROJECT_ID, ORG, agent, deps),
  ]);
  assert.deepEqual(sweeps.map((sweep) => sweep.status).sort(), ["open_already", "opened"]);
  const open = await client.query<{ n: number }>(
    `select count(*)::int as n from session_issue_sweeps where project_id = $1 and status = 'open'`,
    [PROJECT_ID],
  );
  assert.equal(open.rows[0]?.n, 1);
  await Promise.all([
    openInvestigations(PROJECT_ID, ORG, agent, deps),
    openInvestigations(PROJECT_ID, ORG, agent, deps),
  ]);
  const twice = await client.query(
    `select issue_kind, subject_key from session_issue_investigations
      where project_id = $1 and status = 'open' group by issue_kind, subject_key having count(*) > 1`,
    [PROJECT_ID],
  );
  assert.deepEqual(twice.rows, []);
  // A run that lost the race keeps no reservation.
  const reserved = await client.query<{ n: number }>(
    `select count(*)::int as n from session_issue_judge_calls where project_id = $1 and status = 'reserved'`,
    [PROJECT_ID],
  );
  const openRuns = await client.query<{ n: number }>(
    `select (select count(*) from session_issue_sweeps where project_id = $1 and status = 'open')
          + (select count(*) from session_issue_investigations where project_id = $1 and status = 'open') as n`,
    [PROJECT_ID],
  );
  assert.equal(reserved.rows[0]?.n, Number(openRuns.rows[0]?.n));
});

test("proposals sent at once keep to PROPOSE_MAX a sweep", async () => {
  const { client, db } = await seeded();
  const { agent, threads } = scriptedAgent();
  await judgeSessionIssuesJob(PROJECT_ID, jobDepsFor(db, agent));
  const sweep = threads.find((thread) => thread.text.startsWith("Find session issues"));
  assert.ok(sweep);
  const examples = await sessionsOf(client);
  const { operation } = proposeOperation(db);
  const sent = await Promise.allSettled(
    Array.from({ length: PROPOSE_MAX + 3 }, (_, index) =>
      propose(operation, sweep.threadId, {
        title: `Issue ${index}`,
        question: `Did the agent do thing number ${index}?`,
        exampleSessions: examples,
      }),
    ),
  );
  assert.equal(sent.filter((result) => result.status === "fulfilled").length, PROPOSE_MAX);
  assert.equal((await proposals(client)).length, PROPOSE_MAX);
});

test("a checks-only job queued before the flag went off asks and checks nothing", async () => {
  const { client, db } = await seeded();
  const { agent, threads } = scriptedAgent();
  await judgeSessionIssuesJob(PROJECT_ID, jobDepsFor(db, agent));
  const sweep = threads.find((thread) => thread.text.startsWith("Find session issues"))!;
  const { operation } = proposeOperation(db);
  await propose(operation, sweep.threadId, {
    question: TRUE_QUESTION,
    exampleSessions: await sessionsOf(client),
  });
  const { client: questions, asks } = engine();
  const off = await judgeSessionIssuesJob(
    PROJECT_ID,
    jobDepsFor(db, agent, {
      checksOnly: true,
      readQuestions: questions,
      agentEnabled: async () => false,
    }),
  );
  assert.equal(off.status, "gate_off");
  assert.equal(asks(), 0);
  assert.deepEqual(
    (await proposals(client)).map((row) => row.status),
    ["pending"],
  );
});
