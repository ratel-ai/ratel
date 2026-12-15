import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { resolveConfig } from "@/config";
import { buildProblemsDemo } from "@/lib/console/seed/problems-demo";
import type { TextModel, TextRequest } from "@/lib/contracts/models";
import { ch } from "@/lib/platform/clickhouse/read-sql";
import { fakeTextModel } from "@/lib/readings/models/fake";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  type Db,
  jobDeps,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { evalGateSeams } from "@/lib/views/eval-gate/seams";
import { chTestRows, seedProblemsDemo } from "@/lib/views/health/clickhouse-test-support";
import { storeSessionIssues } from "@/lib/views/health/session-issues/store";
import {
  enqueueCauseCheck,
  enqueueIssueJudge,
  JUDGE_JOB,
  judgeModel,
  judgeSessionIssuesJob,
} from "./job";
import { issueKey, JUDGE_CALL_CAP_USD, JUDGE_MAX_ISSUES, judgeGroup } from "./judge";
import { fillEvalGateSeams, issueJudgeRegistration } from "./register";
import { judgeSpendSince, listJudgeCandidates } from "./store";

/**
 * The issue judge (RC-2062) over the session issues demo: a signal run stores the issues, then the
 * judge reads at most ten of them in the stated order with the fake model, stores one finding per
 * issue, checks the model's citations, keeps to the daily budget and stores no text of the
 * customer's. No live model is called.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ANCHOR_MS = Date.UTC(2026, 10, 9, 12);
const runAt = (day: number) => new Date(ANCHOR_MS + HOUR + day * DAY);
const demo = buildProblemsDemo({ anchorMs: ANCHOR_MS });
const SHOW_ALL = { ...resolveProblemThresholds({}), minIssueSessions: 1 };
const ON = resolveConfig({ override: { flags: { sessionIssueModel: true } } });
const OFF = resolveConfig({ override: { flags: { sessionIssueModel: false } } });
const FAKE = resolveConfig({
  env: { MODEL_PROVIDER: "fake" },
  override: { flags: { sessionIssueModel: true } },
});
const ORG = { id: "22222222-2222-4222-8222-222222222222" };

const opened: PGlite[] = [];
after(async () => {
  for (const client of opened) await client.close();
});

/** A database with the demo and its issues stored by one signal run (the store step on). */
async function seeded(over: (db: Db) => Parameters<typeof jobDeps>[3] = () => ({})): Promise<{
  client: PGlite;
  db: Db;
}> {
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
    jobDeps(db, runAt(0), [], {
      storeSessionIssues: (_organization, input) =>
        storeSessionIssues({ ...input, thresholds: SHOW_ALL, requireEvidence: false }, db),
      ...over(db),
    }),
  );
  return { client, db };
}

/** The first session of the prompt, and the first of its steps marked as the issue's. */
function firstIssueStep(user: string): { sessionId: string; eventId: string } | null {
  const lines = user.split("\n");
  let sessionId: string | null = null;
  for (const line of lines) {
    const session = /^Session (.+):$/.exec(line);
    if (session) {
      sessionId = session[1]!;
      continue;
    }
    if (!sessionId || !line.startsWith("{")) continue;
    const step = JSON.parse(line) as { eventId: string; issue: boolean };
    if (step.issue) return { sessionId, eventId: step.eventId };
  }
  return null;
}

/** The fake model, answering with one valid citation (and any extra ones given), counting its calls. */
function judge(
  extra: (request: TextRequest) => Array<{ sessionId: string; eventId: string }> = () => [],
) {
  const asked: TextRequest[] = [];
  const model = fakeTextModel({
    reply: (request) => {
      const cited = firstIssueStep(request.user);
      return JSON.stringify({
        verdict: "real",
        problem: "The tool fails with the same error in many sessions.",
        cause: "The agent sends an argument the tool rejects.",
        check: "Does the agent send the rejected argument?",
        fix: {
          what: "Describe the argument in the schema.",
          steps: ["Add the field.", "Say its format."],
        },
        evidence: [...(cited ? [cited] : []), ...extra(request)],
      });
    },
  });
  const counting: TextModel = {
    ...model,
    complete: (request) => {
      asked.push(request);
      return model.complete(request);
    },
  };
  return { model: counting, asked };
}

const findings = async (client: PGlite) =>
  (
    await client.query<Record<string, unknown>>(
      `select * from session_issue_findings where project_id = '${PROJECT_ID}' order by judged_at, issue_kind, subject_key`,
    )
  ).rows;

const deps = (
  db: Db,
  model: TextModel | null,
  over: Parameters<typeof judgeSessionIssuesJob>[1] = {},
) => ({
  db,
  config: ON,
  model,
  now: () => runAt(0),
  organization: async () => ORG,
  // No question engine: the check of a cause has its own tests (`check.integration.test.ts`).
  questions: null,
  ...over,
});

test("with the flag off, or with no model, a signal run queues no judge job and the job calls no model", async () => {
  const queued: string[] = [];
  const calls: string[] = [];
  const { client, db } = await seeded((db) => ({
    enqueueIssueJudge: async (projectId, organization) => {
      calls.push(projectId);
      const wrote = await enqueueIssueJudge(projectId, organization, { db, config: OFF });
      if (wrote) queued.push(projectId);
    },
  }));
  // The seam was reached, and the flag kept it from queueing.
  assert.deepEqual(calls, [PROJECT_ID]);
  const jobs = async () =>
    (await client.query(`select id from jobs where kind = '${JUDGE_JOB}'`)).rows.length;
  assert.deepEqual(queued, []);
  assert.equal(await jobs(), 0);

  // No model configured: nothing is queued either.
  assert.equal(judgeModel(ON, "test"), null);
  assert.equal(
    await enqueueIssueJudge(PROJECT_ID, ORG, { db, config: ON, environment: "test" }),
    false,
  );
  assert.equal(await jobs(), 0);

  const { model, asked } = judge();
  const off = await judgeSessionIssuesJob(PROJECT_ID, deps(db, model, { config: OFF }));
  assert.equal(off.status, "gate_off");
  const none = await judgeSessionIssuesJob(PROJECT_ID, deps(db, null));
  assert.equal(none.status, "no_model");
  assert.equal(asked.length, 0);
  assert.equal((await findings(client)).length, 0);
});

test("with the flag on and a model, the signal run queues one judge job, and not a second while it waits", async () => {
  const { client, db } = await seeded((db) => ({
    enqueueIssueJudge: (projectId, organization) =>
      enqueueIssueJudge(projectId, organization, { db, config: FAKE, environment: "test" }),
  }));
  assert.ok(judgeModel(FAKE, "test"));
  const jobs = (
    await client.query<{ kind: string }>(`select kind from jobs where kind = '${JUDGE_JOB}'`)
  ).rows;
  assert.equal(jobs.length, 1);
  assert.equal(
    await enqueueIssueJudge(PROJECT_ID, ORG, { db, config: FAKE, environment: "test" }),
    false,
  );
  assert.deepEqual(Object.keys(issueJudgeRegistration.jobs ?? {}), [JUDGE_JOB]);
});

test("a run judges at most ten issues in the stated order, one finding each; unchanged facts are not judged again", async () => {
  const { client, db } = await seeded();
  const candidates = await listJudgeCandidates(PROJECT_ID, db);
  const eligible = candidates.filter((candidate) => judgeGroup(candidate.input) !== null);
  assert.ok(eligible.length > 0, "the demo has issues to judge");
  const { model, asked } = judge();

  const first = await judgeSessionIssuesJob(PROJECT_ID, deps(db, model));
  assert.equal(first.status, "done");
  assert.ok(asked.length <= JUDGE_MAX_ISSUES);
  assert.equal(asked.length, Math.min(JUDGE_MAX_ISSUES, eligible.length) - first.skipped);
  const rows = await findings(client);
  assert.equal(rows.length, first.judged);
  assert.equal(
    new Set(rows.map((row) => `${row.issue_kind}:${row.subject_key}`)).size,
    rows.length,
  );

  // The order: groups never go back (to look at, cause without a fix, with a fix), the widest first within one.
  const groupOf = new Map(
    candidates.map((c) => [issueKey(c.row.kind, c.row.subjectKey), judgeGroup(c.input)]),
  );
  const rank = new Map(
    candidates.map((c, index) => [issueKey(c.row.kind, c.row.subjectKey), index]),
  );
  const order = asked.map((request) => {
    const facts = JSON.parse(/^Issue facts:\n(.+)$/m.exec(request.user)![1]!) as {
      kind: string;
      subject: string;
    };
    return issueKey(facts.kind, facts.subject);
  });
  for (let i = 1; i < order.length; i++) {
    const [a, b] = [order[i - 1]!, order[i]!];
    assert.ok(
      groupOf.get(a)! < groupOf.get(b)! ||
        (groupOf.get(a) === groupOf.get(b) && rank.get(a)! < rank.get(b)!),
      `${a} before ${b}`,
    );
  }
  for (const row of rows) {
    assert.equal(row.verdict, "real");
    assert.equal(row.tier, "hypothesis");
    assert.equal((row.citations as unknown[]).length, 1);
    // The sessions it was shown, by id: the cited one among them, and no more than six.
    const read = row.read_session_ids as string[];
    assert.ok(read.length > 0 && read.length <= 6);
    assert.ok(read.includes((row.citations as Array<{ sessionId: string }>)[0]!.sessionId));
    assert.ok(
      read.every((id) => /^[\w.:-]+$/.test(id)),
      "ids only",
    );
  }

  // A second run with the same facts asks nothing about an issue already judged.
  const judged = new Set(
    rows.map((row) => issueKey(String(row.issue_kind), String(row.subject_key))),
  );
  const before = asked.length;
  await judgeSessionIssuesJob(PROJECT_ID, deps(db, model));
  for (const request of asked.slice(before)) {
    const facts = JSON.parse(/^Issue facts:\n(.+)$/m.exec(request.user)![1]!) as {
      kind: string;
      subject: string;
    };
    assert.ok(!judged.has(issueKey(facts.kind, facts.subject)), facts.subject);
  }
  if (eligible.length <= JUDGE_MAX_ISSUES) assert.equal(asked.length, before);
});

test("a citation outside the issue is dropped, and an answer with none left is stored as unclear", async () => {
  const { client, db } = await seeded();
  const outside = fakeTextModel({
    reply: (request) => {
      const cited = firstIssueStep(request.user)!;
      return JSON.stringify({
        verdict: "real",
        problem: "A problem.",
        cause: null,
        check: "Is it so?",
        fix: null,
        evidence: [
          { sessionId: "another-session", eventId: cited.eventId },
          { sessionId: cited.sessionId, eventId: "00000000-0000-4000-8000-000000000000" },
        ],
      });
    },
  });
  const run = await judgeSessionIssuesJob(PROJECT_ID, deps(db, outside));
  assert.ok(run.judged > 0);
  for (const row of await findings(client)) {
    assert.equal(row.verdict, "unclear");
    assert.deepEqual(row.citations, []);
  }

  // A valid citation beside an invalid one: only the valid one is kept, and the verdict stands.
  const { model } = judge(() => [{ sessionId: "another-session", eventId: "x" }]);
  await client.query("delete from session_issue_findings");
  await judgeSessionIssuesJob(PROJECT_ID, deps(db, model));
  for (const row of await findings(client)) {
    assert.equal(row.verdict, "real");
    assert.equal((row.citations as Array<{ sessionId: string }>).length, 1);
    assert.notEqual(
      (row.citations as Array<{ sessionId: string }>)[0]!.sessionId,
      "another-session",
    );
  }
});

test("a call the daily budget refuses is not made and stores nothing; a later run judges the issue", async () => {
  const { client, db } = await seeded();
  fillEvalGateSeams(evalGateSeams);
  const { model, asked } = judge();
  // Room for two calls at the fake model's reservation.
  const run = await judgeSessionIssuesJob(
    PROJECT_ID,
    deps(db, model, { dailyBudgetUsd: JUDGE_CALL_CAP_USD * 2.5 }),
  );
  assert.ok(run.refused > 0, "some calls are refused");
  assert.equal(asked.length, 2);
  assert.equal((await findings(client)).length, 2);
  assert.ok(
    Math.abs((await judgeSpendSince(PROJECT_ID, new Date(0), db)) - JUDGE_CALL_CAP_USD * 2) < 1e-9,
  );

  // The next day the budget has room again: the refused issues are judged, the judged ones are not.
  const later = await judgeSessionIssuesJob(
    PROJECT_ID,
    deps(db, model, { now: () => runAt(1.1), dailyBudgetUsd: 10 }),
  );
  assert.equal(later.refused, 0);
  assert.equal((await findings(client)).length, 2 + later.judged);
  assert.equal(asked.length, 2 + later.judged + later.failed);
});

test("without content no message text is sent, and no prompt or message text is stored", async () => {
  const { client, db } = await seeded();
  const errors = (
    await chTestRows<{ error: string }>(
      ch`SELECT DISTINCT error FROM (
        SELECT if(JSONType(payload, 'error') = 'String', JSONExtractString(payload, 'error'),
          if(JSONHas(payload, 'error') AND JSONType(payload, 'error') != 'Null',
            JSONExtractRaw(payload, 'error'), NULL)) AS error
        FROM trace_events FINAL WHERE project_id = ${PROJECT_ID}
      ) WHERE error IS NOT NULL`,
    )
  ).map((row) => row.error);
  const { model, asked } = judge();
  await judgeSessionIssuesJob(PROJECT_ID, deps(db, model, { allowContent: async () => false }));
  assert.ok(asked.length > 0);
  for (const request of asked) {
    for (const line of request.user.split("\n").filter((l) => l.startsWith('{"eventId"'))) {
      const step = JSON.parse(line) as { kind: string; text?: string };
      assert.notEqual(step.kind, "ask");
      assert.equal(step.text, undefined);
    }
  }
  const stored = JSON.stringify(await findings(client));
  for (const request of asked) {
    assert.ok(!stored.includes(request.system.slice(0, 40)));
    assert.ok(!stored.includes("Issue facts"));
  }
  for (const error of errors.filter((e) => e.length > 12))
    assert.ok(!stored.includes(error), error);
});

test("two callers at once queue one judge job, and one checks-only job", async () => {
  const { client, db } = await seeded();
  await client.query(`delete from jobs where kind = '${JUDGE_JOB}'`);
  const deps = { db, config: FAKE, environment: "test" };
  const queued = await Promise.all([
    enqueueIssueJudge(PROJECT_ID, ORG, deps),
    enqueueIssueJudge(PROJECT_ID, ORG, deps),
  ]);
  assert.deepEqual(queued.sort(), [false, true]);
  const count = async () =>
    (
      await client.query<{ n: number }>(
        `select count(*)::int as n from jobs where kind = '${JUDGE_JOB}' and status = 'queued'`,
      )
    ).rows[0]?.n;
  assert.equal(await count(), 1);
  await client.query(`delete from jobs where kind = '${JUDGE_JOB}'`);
  const checks = await Promise.all([
    enqueueCauseCheck(PROJECT_ID, db),
    enqueueCauseCheck(PROJECT_ID, db),
  ]);
  assert.deepEqual(checks.sort(), [false, true]);
  assert.equal(await count(), 1);
});
