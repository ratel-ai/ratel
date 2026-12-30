import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { resolveConfig } from "@/config";
import { composition } from "@/lib/composition/ports";
import { buildProblemsDemo } from "@/lib/console/seed/problems-demo";
import type { ClosedQuestionClient } from "@/lib/contracts/closed-questions";
import { ch } from "@/lib/platform/clickhouse/read-sql";
import { fakeTextModel } from "@/lib/readings/models/fake";
import { errorTemplate } from "@/lib/readings/trace-problems/fingerprint";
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
import {
  CHECK_MIN_ANSWERED,
  type CheckIssue,
  checkFinding,
  checkPasses,
  checkSentence,
  pendingChecks,
} from "./check";
import { judgeSessionIssuesJob } from "./job";
import { readIssueFinding, saveFinding } from "./store";

/**
 * The check of a model's cause on the traces (RC-2063), over the session issues demo: its
 * `get_order` error is in 24 sessions, and 50 clean sessions call `get_order` without it. A fake
 * question engine answers from the steps it is shown. No live model is called.
 */

const HOUR = 3_600_000;
const ANCHOR_MS = Date.UTC(2026, 10, 9, 12);
const NOW = new Date(ANCHOR_MS + HOUR);
const demo = buildProblemsDemo({ anchorMs: ANCHOR_MS });
const SHOW_ALL = { ...resolveProblemThresholds({}), minIssueSessions: 1 };
const ORG = { id: "22222222-2222-4222-8222-222222222222" };
const QUESTION = "Does the order lookup fail because the order is missing?";

const opened: PGlite[] = [];
after(async () => {
  for (const client of opened) await client.close();
});

async function seeded(): Promise<{ client: PGlite; db: Db; issue: CheckIssue; findingId: string }> {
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
  const { rows } = await client.query<{
    kind: string;
    subject_key: string;
    tool_ids: string[];
    window_days: number;
    example_session_ids: string[];
  }>(
    `select kind, subject_key, tool_ids, window_days, example_session_ids from trace_session_issues
      where project_id = '${PROJECT_ID}' and kind = 'error_group' and subject_key like 'get_order|%'
      order by sessions desc limit 1`,
  );
  const row = rows[0];
  assert.ok(row, "the demo stores the get_order error group");
  const issue: CheckIssue = {
    kind: row.kind,
    subjectKey: row.subject_key,
    toolIds: row.tool_ids,
    windowDays: row.window_days,
    // As the judge records them: the issue's examples it was shown.
    readSessionIds: row.example_session_ids.slice(0, 6),
  };
  const findingId = await saveFinding(
    {
      projectId: PROJECT_ID,
      issueKind: issue.kind,
      subjectKey: issue.subjectKey,
      factsHash: "h",
      answer: {
        verdict: "real",
        problem: "The order lookup fails.",
        cause: "The order is missing.",
        check: QUESTION,
        fix: null,
        citations: [{ sessionId: "s", eventId: "e" }],
        dropped: 0,
      },
      readSessionIds: issue.readSessionIds,
      model: "fake-model-local",
      spend: { usd: 0, inputTokens: 0, outputTokens: 0 },
      now: NOW,
    },
    db,
  );
  return { client, db, issue, findingId };
}

/** A question engine that answers each session from its steps, counting its calls and what it read. */
function engine(answer: (content: string) => "yes" | "no" | null) {
  const read: string[] = [];
  let calls = 0;
  const client: ClosedQuestionClient = {
    model: "fake-engine",
    async decide() {
      throw new Error("the check asks in batches");
    },
    async decideBatch(requests) {
      calls += 1;
      return {
        answers: requests.map((request) => {
          read.push(request.content);
          return request.questions.map((question) => ({
            id: question.id,
            answer: answer(request.content),
            probability: 0.9,
            reasoned: false,
          }));
        }),
        inputTokens: 100 * requests.length,
        outputTokens: 0,
      };
    },
  };
  return { client, read, calls: () => calls };
}

/** True where the order lookup failed: the planted true cause. */
const FAILED_LOOKUP = /"tool":"get_order","outcome":"error"/;
const trueCause = () => engine((content) => (FAILED_LOOKUP.test(content) ? "yes" : "no"));

const deps = (
  db: Db,
  client: ClosedQuestionClient | null,
  over: Partial<Parameters<typeof checkFinding>[3]> = {},
) => ({
  db,
  client,
  allowContent: true,
  now: NOW,
  dailyBudgetUsd: 10,
  ...over,
});

test("the pass rule: 70% with the issue, at most a third of that without, 10 answered on each side", () => {
  assert.equal(
    checkPasses({ withAnswered: 20, withYes: 17, withoutAnswered: 20, withoutYes: 2 }),
    true,
  );
  assert.equal(
    checkPasses({ withAnswered: 20, withYes: 13, withoutAnswered: 20, withoutYes: 2 }),
    false,
  );
  assert.equal(
    checkPasses({ withAnswered: 20, withYes: 18, withoutAnswered: 20, withoutYes: 7 }),
    false,
  );
  assert.equal(
    checkPasses({ withAnswered: 9, withYes: 9, withoutAnswered: 20, withoutYes: 0 }),
    false,
  );
  assert.equal(
    checkSentence({ withAnswered: 20, withYes: 17, withoutAnswered: 20, withoutYes: 2 }),
    "true in 17 of 20 sessions with the issue, 2 of 20 without",
  );
});

test("a planted true cause passes and is stored as Supported with its counts", async () => {
  const { db, issue, findingId } = await seeded();
  const { client: questions } = trueCause();
  const result = await checkFinding(
    PROJECT_ID,
    { id: findingId, checkQuestion: QUESTION },
    issue,
    deps(db, questions),
  );
  assert.equal(result.status, "checked");
  assert.equal(result.tier, "supported");
  assert.ok(result.counts && result.counts.withAnswered >= CHECK_MIN_ANSWERED);
  assert.ok(result.counts && result.counts.withoutAnswered >= CHECK_MIN_ANSWERED);
  assert.equal(result.counts?.withYes, result.counts?.withAnswered);
  // A few sessions without this error group still had another failed lookup (the planted outage).
  assert.ok(result.counts && result.counts.withoutYes < result.counts.withoutAnswered / 3);
  const finding = await readIssueFinding(PROJECT_ID, issue.kind, issue.subjectKey, db);
  assert.equal(finding?.tier, "supported");
  assert.equal(finding?.showCause, true);
  assert.deepEqual(finding?.checkCounts, result.counts);

  // Never a session the judge read, and never one that does not call the issue's tool.
  const asked = [...(result.asked?.with ?? []), ...(result.asked?.without ?? [])];
  const judged = new Set(issue.readSessionIds);
  for (const sessionId of asked) assert.ok(!judged.has(sessionId), sessionId);
  const rows = await chTestRows<{ session_id: string }>(
    ch`SELECT DISTINCT session_id FROM trace_events FINAL
      WHERE project_id = ${PROJECT_ID} AND tool_id = 'get_order' AND session_id IN ${asked}`,
  );
  assert.equal(rows.length, asked.length);
});

test("the check leaves out the sessions the finding records as read, after the issue's examples changed", async () => {
  const { client, db, issue } = await seeded();
  // Sessions with the issue that are not among its examples: the ones a check would ask first.
  const first = await checkFinding(
    PROJECT_ID,
    { id: "00000000-0000-4000-8000-000000000000", checkQuestion: QUESTION },
    issue,
    deps(db, trueCause().client),
  );
  const read = (first.asked?.with ?? []).slice(0, 6);
  assert.equal(read.length, 6);
  // The judge was shown those six; the finding records them, and its check is pending.
  await client.query(
    "update session_issue_findings set read_session_ids = $1, check_counts = null, tier = 'hypothesis'",
    [read],
  );
  // Later runs change the issue's examples, and not its facts: the finding is not judged again.
  await client.query(
    `update trace_session_issues set example_session_ids = '{}' where kind = $1 and subject_key = $2`,
    [issue.kind, issue.subjectKey],
  );
  const [pending] = await pendingChecks(PROJECT_ID, db, 10);
  assert.ok(pending);
  assert.deepEqual(pending.readSessionIds, read);
  const result = await checkFinding(
    PROJECT_ID,
    { id: pending.id, checkQuestion: QUESTION },
    pending,
    deps(db, trueCause().client),
  );
  assert.equal(result.status, "checked");
  const asked = [...(result.asked?.with ?? []), ...(result.asked?.without ?? [])];
  assert.ok(asked.length > 0);
  for (const sessionId of read) assert.ok(!asked.includes(sessionId), sessionId);
});

test("a planted wrong cause, true as often without the issue, stays a Hypothesis, not to be shown", async () => {
  const { db, issue, findingId } = await seeded();
  const always = engine(() => "yes");
  const result = await checkFinding(
    PROJECT_ID,
    { id: findingId, checkQuestion: QUESTION },
    issue,
    deps(db, always.client),
  );
  assert.equal(result.tier, "hypothesis");
  assert.equal(result.counts?.withoutYes, result.counts?.withoutAnswered);
  const finding = await readIssueFinding(PROJECT_ID, issue.kind, issue.subjectKey, db);
  assert.equal(finding?.tier, "hypothesis");
  assert.equal(finding?.showCause, false);
  assert.equal(finding?.cause, "The order is missing.");
});

test("fewer than 10 answered sessions on one side gives a Hypothesis", async () => {
  const { db, issue, findingId } = await seeded();
  // The engine abstains on the sessions with the failure: none of them is answered.
  const abstains = engine((content) => (FAILED_LOOKUP.test(content) ? null : "no"));
  const result = await checkFinding(
    PROJECT_ID,
    { id: findingId, checkQuestion: QUESTION },
    issue,
    deps(db, abstains.client),
  );
  assert.equal(result.counts?.withAnswered, 0);
  assert.equal(result.tier, "hypothesis");
});

test("a second check of the same question on the same sessions answers from the cache, with no call", async () => {
  const { client, db, issue, findingId } = await seeded();
  const questions = trueCause();
  const first = await checkFinding(
    PROJECT_ID,
    { id: findingId, checkQuestion: QUESTION },
    issue,
    deps(db, questions.client),
  );
  assert.ok(questions.calls() > 0);
  await client.query("update session_issue_findings set check_counts = null, tier = 'hypothesis'");
  const before = questions.calls();
  const second = await checkFinding(
    PROJECT_ID,
    { id: findingId, checkQuestion: QUESTION },
    issue,
    deps(db, questions.client),
  );
  assert.equal(questions.calls(), before);
  assert.equal(second.calls, 0);
  assert.deepEqual(second.counts, first.counts);
  assert.equal(second.tier, "supported");
});

test("without content the engine reads no message; a check the budget refuses asks nothing and stores nothing", async () => {
  const { db, issue, findingId } = await seeded();
  const errors = (
    await chTestRows<{ error: string }>(
      ch`SELECT DISTINCT error FROM (
        SELECT coalesce(error_message, if(JSONType(payload, 'error') = 'String', JSONExtractString(payload, 'error'),
          if(JSONHas(payload, 'error') AND JSONType(payload, 'error') != 'Null',
            JSONExtractRaw(payload, 'error'), NULL))) AS error
        FROM trace_events FINAL WHERE project_id = ${PROJECT_ID} AND tool_id = 'get_order'
      ) WHERE error IS NOT NULL`,
    )
  )
    .map((row) => row.error)
    // A message with no id, number or quoted value in it is its own template, which may be shown.
    .filter((error) => errorTemplate(error) !== error);
  assert.ok(errors.length > 0);
  const refused = trueCause();
  const result = await checkFinding(
    PROJECT_ID,
    { id: findingId, checkQuestion: QUESTION },
    issue,
    deps(db, refused.client, { dailyBudgetUsd: 0 }),
  );
  assert.equal(result.status, "refused");
  assert.equal(refused.calls(), 0);
  assert.equal(
    (await readIssueFinding(PROJECT_ID, issue.kind, issue.subjectKey, db))?.checkCounts,
    null,
  );

  const quiet = trueCause();
  await checkFinding(
    PROJECT_ID,
    { id: findingId, checkQuestion: QUESTION },
    issue,
    deps(db, quiet.client, { allowContent: false }),
  );
  assert.ok(quiet.read.length > 0);
  for (const content of quiet.read)
    for (const error of errors) assert.ok(!content.includes(error), error);
});

test("through the job: with the flag off nothing is asked; on, a judged cause is checked once", async () => {
  const { client, db } = await seeded();
  await client.query("delete from session_issue_findings");
  const reply = fakeTextModel({
    reply: (request) => {
      const session = /^Session (.+):$/m.exec(request.user)?.[1] ?? "";
      const step = request.user
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as { eventId: string; issue: boolean })
        .find((one) => one.issue);
      return JSON.stringify({
        verdict: "real",
        problem: "p",
        cause: "c",
        check: QUESTION,
        fix: null,
        evidence: step ? [{ sessionId: session, eventId: step.eventId }] : [],
      });
    },
  });
  const questions = trueCause();
  const common = {
    db,
    model: reply,
    now: () => NOW,
    organization: async () => ORG,
    questions: questions.client,
  };
  const off = await judgeSessionIssuesJob(PROJECT_ID, {
    ...common,
    config: resolveConfig({ override: { flags: { sessionIssueModel: false } } }),
  });
  assert.equal(off.status, "gate_off");
  assert.equal(questions.calls(), 0);

  const on = await judgeSessionIssuesJob(PROJECT_ID, {
    ...common,
    config: resolveConfig({ override: { flags: { sessionIssueModel: true } } }),
  });
  assert.ok(on.judged > 0);
  assert.ok(on.checked > 0);
  assert.ok(questions.calls() > 0);
  const { rows } = await client.query<{ n: number }>(
    "select count(*)::int as n from session_issue_findings where check_counts is not null and check_counts <> '{}'::jsonb",
  );
  assert.equal(rows[0]?.n, on.checked);
  // A cause with too few sessions on a side is stored with empty counts, and asked nothing.
  const { rows: empty } = await client.query<{ n: number }>(
    "select count(*)::int as n from session_issue_findings where check_counts = '{}'::jsonb and tier = 'hypothesis'",
  );
  const { rows: all } = await client.query<{ n: number }>(
    "select count(*)::int as n from session_issue_findings where check_counts is not null",
  );
  assert.equal(all[0]?.n, (rows[0]?.n ?? 0) + (empty[0]?.n ?? 0));
});

test("through the job: the edition's engine is asked only for an organization with its vendor", async (t) => {
  const { db } = await seeded();
  const edition = trueCause();
  const previous = composition.closedQuestions;
  composition.closedQuestions = {
    vendor: "levanto",
    configured: () => true,
    client: () => edition.client,
  };
  t.after(() => {
    composition.closedQuestions = previous;
  });
  const checkFor = (decisions: "custom" | "levanto") =>
    judgeSessionIssuesJob(PROJECT_ID, {
      db,
      now: () => NOW,
      organization: async () => ORG,
      agentEnabled: async () => true,
      allowContent: async () => true,
      checksOnly: true,
      providers: { decisions, claude: null },
    });
  // `custom` has no address here, so the core's engine has no client: no call leaves the test.
  const other = await checkFor("custom");
  assert.equal(edition.calls(), 0);
  assert.equal(other.checked, 0);

  const own = await checkFor("levanto");
  assert.ok(edition.calls() > 0);
  assert.equal(own.checked, 1);
});

test("with fewer than CHECK_MIN_ANSWERED sessions on a side, nothing is asked or reserved, and the cause stays a Hypothesis", async () => {
  const { client, db, issue, findingId } = await seeded();
  // Leave 3 sessions with the failure: the rest are recorded as read.
  const failed = await chTestRows<{ session_id: string }>(
    ch`SELECT DISTINCT session_id FROM trace_events FINAL
      WHERE project_id = ${PROJECT_ID} AND tool_id = 'get_order' AND type LIKE '%error%'
      ORDER BY session_id`,
  );
  const ids = failed.map((row) => row.session_id);
  assert.ok(ids.length > 3);
  const few = engine((content) => (FAILED_LOOKUP.test(content) ? "yes" : "no"));
  const result = await checkFinding(
    PROJECT_ID,
    { id: findingId, checkQuestion: QUESTION },
    { ...issue, readSessionIds: ids.slice(3) },
    deps(db, few.client),
  );
  assert.equal(result.status, "too_few");
  assert.equal(result.tier, "hypothesis");
  assert.equal(few.calls(), 0);
  const reserved = await client.query<{ n: number }>(
    `select count(*)::int as n from session_issue_judge_calls where project_id = $1 and purpose = 'check'`,
    [PROJECT_ID],
  );
  assert.equal(reserved.rows[0]?.n, 0);
  const stored = await client.query<{ tier: string; check_counts: unknown }>(
    `select tier, check_counts from session_issue_findings where id = $1`,
    [findingId],
  );
  // Counts stay empty (none was asked), so it is not shown, and not checked again for these facts.
  assert.deepEqual(stored.rows[0], { tier: "hypothesis", check_counts: {} });
});

test("the pass rule at its bounds: exactly 70%, exactly a third, and 10 answered pass; one less fails", () => {
  const pass = (
    withAnswered: number,
    withYes: number,
    withoutAnswered: number,
    withoutYes: number,
  ) => checkPasses({ withAnswered, withYes, withoutAnswered, withoutYes });
  // 70% with the issue: 14 of 20 passes, 13 of 20 does not.
  assert.equal(pass(20, 14, 20, 0), true);
  assert.equal(pass(20, 13, 20, 0), false);
  // A third of that rate without it: 75% with, so 25% without passes, 30% does not.
  assert.equal(pass(20, 15, 20, 5), true);
  assert.equal(pass(20, 15, 20, 6), false);
  // Every session with it: a third without, 10 of 30, passes; 11 of 30 does not.
  assert.equal(pass(30, 30, 30, 10), true);
  assert.equal(pass(30, 30, 30, 11), false);
  // 10 answered on each side: 10 passes, 9 does not, on either side.
  assert.equal(pass(10, 10, 10, 0), true);
  assert.equal(pass(9, 9, 10, 0), false);
  assert.equal(pass(10, 10, 9, 0), false);
});
