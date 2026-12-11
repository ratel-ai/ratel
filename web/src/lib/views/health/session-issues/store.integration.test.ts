import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { resolveConfig } from "@/config";
import {
  buildProblemsDemo,
  problemsDemoEventId,
  problemsDemoRows,
} from "@/lib/console/seed/problems-demo";
import { insertProblemsDemo } from "@/lib/console/seed/problems-demo-store";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import { organizations } from "@/lib/platform/db/test-support";
import type { Organization } from "@/lib/platform/organizations";
import { analyzeProblems } from "@/lib/readings/trace-problems/analyze";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import {
  PROBLEM_KINDS,
  type ProblemEventRow,
  WINDOW_PROBLEM_KINDS,
} from "@/lib/readings/trace-problems/types";
import {
  type ComputeJobDeps,
  computeProjectTraceSignals,
} from "@/lib/readings/trace-signals/signals/compute-job";
import {
  count,
  type Db,
  jobDeps,
  ORGANIZATION_ID,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { sessionFixesEnabled } from "@/lib/views/fixes/gate";
import { loadFixes } from "@/lib/views/fixes/load";
import { measureFix } from "@/lib/views/fixes/session-effect";
import { sessionIssueFixKind } from "@/lib/views/fixes/session-issues";
import {
  measureAppliedFixes,
  SESSION_ISSUE_MISSES_TO_RESOLVE,
  type StoreSessionIssuesResult,
  storeSessionIssues,
  storeSessionIssuesWhenEnabled,
} from "./store";
import {
  decideSessionIssues,
  listAppliedSessionIssues,
  listOpenSessionIssues,
  reopenSessionIssues,
} from "./stored";

/** Every issue stored, however few its sessions: the demo plants each kind in a few sessions; the threshold has its own test. */
const SHOW_ALL = { ...resolveProblemThresholds({}), minIssueSessions: 1 };

/**
 * Session issues stored by the signal run (RC-400), over the session issues
 * demo: the first run writes every issue of the window, the next updates the
 * same rows, an issue missed twice in a row resolves and one found again
 * reopens, a status a person set is kept, the flag decides whether anything
 * is read or written, and a failure never fails the run.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ANCHOR_MS = Date.UTC(2026, 10, 9, 12);
/** Signal runs a day apart, the first an hour after the demo's last session. */
const runAt = (day: number) => new Date(ANCHOR_MS + HOUR + day * DAY);
const demo = buildProblemsDemo({ anchorMs: ANCHOR_MS });
const generated: ProblemEventRow[] = problemsDemoRows(demo.events).map((row) => ({
  ...row,
  id: problemsDemoEventId(PROJECT_ID, row.id),
}));

interface StoredRow {
  id: string;
  kind: string;
  subject_key: string;
  status: string;
  missed_runs: number;
  last_run_id: string | null;
  resolved_at: string | null;
  sessions: number;
  calls: number;
  occurrences: number;
  severity: string;
  window_days: number;
  example_session_ids: string[];
  first_seen_at: Date;
  updated_at: Date;
}

const stored = async (client: PGlite, where = "true") =>
  (
    await client.query<StoredRow>(
      `select * from trace_session_issues where project_id = '${PROJECT_ID}' and ${where} order by kind, subject_key`,
    )
  ).rows;

/** The project's organization as the pages hand it to `loadFixes`: the fixture row is all these reads take. */
async function organizationOf(db: Db): Promise<Organization> {
  const [organization] = await db
    .select()
    .from(organizations)
    .where(eq(organizations.id, ORGANIZATION_ID));
  return organization as unknown as Organization;
}

/** Every database a test opened: closed at the end, so a failed test does not keep the process alive. */
const opened: PGlite[] = [];

async function seeded(): Promise<{ client: PGlite; db: Db }> {
  const { client, db } = await setupDb();
  opened.push(client);
  await insertProblemsDemo(client, PROJECT_ID, demo.events);
  // A project's first reading here is a quick week (the early reading); the tests are about the full window,
  // so that first reading is made here, with the store step off as the shared deps leave it.
  await computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "scheduled" },
    jobDeps(db, new Date(ANCHOR_MS)),
  );
  return { client, db };
}

/** An issue whose every session is one of its examples: deleting those sessions takes it out of the window whole. */
const removable = (rows: readonly StoredRow[]) =>
  rows.find((row) => row.sessions <= 5 && row.example_session_ids.length === row.sessions)!;

/** One signal run at `now` with the store step on, against the test database. */
async function run(db: Db, now: Date, over: Partial<ComputeJobDeps> = {}) {
  const results: (StoreSessionIssuesResult | null)[] = [];
  const result = await computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "scheduled" },
    jobDeps(db, now, [], {
      storeSessionIssues: async (_organization, input) => {
        const written = await storeSessionIssues(
          { ...input, thresholds: SHOW_ALL, requireEvidence: false },
          db,
        );
        results.push(written);
        return written;
      },
      ...over,
    }),
  );
  return { result, written: results[0] ?? null };
}

test("with the flag on, a signal run writes every issue of its window, each with the figures a fix needs and no message text", async () => {
  const { client, db } = await seeded();
  const { result, written } = await run(db, runAt(0));
  assert.equal(result.outcome, "completed");
  assert.ok(result.runId);

  // The run's window is the plan's (90 days here): the whole demo, read as the page reads it.
  const oldestAt = Math.min(...generated.map((row) => row.at));
  const expected = analyzeProblems(generated, {
    thresholds: SHOW_ALL,
    windowMs: runAt(0).getTime() - oldestAt,
  }).problems;
  const rows = await stored(client);
  assert.equal(rows.length, expected.length);
  assert.deepEqual(written, {
    issues: expected.length,
    opened: expected.length,
    resolved: 0,
    capped: false,
  });
  assert.deepEqual(
    rows.map((row) => `${row.kind}:${row.subject_key}`).sort(),
    expected.map((problem) => problem.id).sort(),
  );
  // The window kinds need a control and the evidence check, which this run turns off.
  for (const kind of PROBLEM_KINDS.filter((one) => !WINDOW_PROBLEM_KINDS.includes(one)))
    assert.ok(
      rows.some((row) => row.kind === kind),
      `the demo plants ${kind}`,
    );
  assert.ok(
    rows.every(
      (row) =>
        row.status === "open" &&
        row.missed_runs === 0 &&
        row.last_run_id === result.runId &&
        row.window_days === 90,
    ),
  );

  const problem = expected.find((one) => one.kind === "retry_while_failing")!;
  const [row] = await client
    .query<Record<string, unknown>>(
      `select * from trace_session_issues where kind = $1 and subject_key = $2`,
      [problem.kind, problem.subjectKey],
    )
    .then((r) => r.rows);
  assert.deepEqual(
    {
      tool_ids: row!.tool_ids,
      severity: row!.severity,
      occurrences: row!.occurrences,
      calls: row!.calls,
      sessions: row!.sessions,
      tool_ms: Number(row!.tool_ms),
      args_bytes: Number(row!.args_bytes),
      cost_usd: row!.cost_usd === null ? null : Number(row!.cost_usd),
      metrics: row!.metrics,
      error_key: row!.error_key,
      error_template: row!.error_template,
      error_class: row!.error_class,
      error_no_detail: row!.error_no_detail,
      example_session_ids: row!.example_session_ids,
      first_seen_at: (row!.first_seen_at as Date).getTime(),
      last_seen_at: (row!.last_seen_at as Date).getTime(),
    },
    {
      tool_ids: [...problem.toolIds],
      severity: problem.severity,
      occurrences: problem.occurrences,
      calls: problem.calls,
      sessions: problem.sessions,
      tool_ms: problem.toolMs,
      args_bytes: problem.argsBytes,
      cost_usd: problem.costUsd,
      metrics: problem.metrics,
      error_key: problem.error!.key,
      error_template: problem.error!.template,
      error_class: problem.error!.errorClass,
      error_no_detail: problem.error!.noDetail,
      example_session_ids: problem.examples.map((example) => example.sessionId),
      first_seen_at: problem.firstSeenAt,
      last_seen_at: problem.lastSeenAt,
    },
  );
  assert.ok(rows.every((one) => one.example_session_ids.length <= 5));

  // Only the fingerprint's template is kept: no message as the tool sent it.
  const dump = JSON.stringify((await client.query(`select * from trace_session_issues`)).rows);
  const templates = new Set(expected.flatMap((one) => (one.error ? [one.error.template] : [])));
  const raw = [
    ...new Set(
      generated.flatMap((one) => (one.error && !templates.has(one.error) ? [one.error] : [])),
    ),
  ];
  assert.ok(raw.length > 0, "the demo's messages hold ids and values the template replaces");
  for (const message of raw)
    assert.ok(!dump.includes(message), "a message as sent is never stored");
});

test("a second run updates the same rows; an issue missed twice in a row resolves, and one found again reopens", async () => {
  const { client, db } = await seeded();
  const first = await run(db, runAt(0));
  const before = await stored(client);

  const second = await run(db, runAt(1));
  const after = await stored(client);
  assert.deepEqual(second.written, {
    issues: before.length,
    opened: 0,
    resolved: 0,
    capped: false,
  });
  assert.deepEqual(
    after.map((row) => row.id),
    before.map((row) => row.id),
    "the same rows, not new ones",
  );
  assert.ok(
    after.every(
      (row) =>
        row.last_run_id === second.result.runId &&
        row.last_run_id !== first.result.runId &&
        row.missed_runs === 0,
    ),
  );
  assert.ok(
    after.every((row, index) => row.updated_at.getTime() > before[index]!.updated_at.getTime()),
  );
  assert.deepEqual(
    after.map((row) => row.first_seen_at.getTime()),
    before.map((row) => row.first_seen_at.getTime()),
    "the first sighting is kept",
  );

  // One issue's sessions leave the window: every session it was seen in is an example, so deleting them removes it.
  const gone = removable(before);
  assert.ok(gone, "an issue small enough to remove whole");
  await client.query(`delete from trace_events where project_id = $1 and session_id = any($2)`, [
    PROJECT_ID,
    gone.example_session_ids,
  ]);

  const third = await run(db, runAt(2));
  const missedOnce = (await stored(client, `id = '${gone.id}'`))[0]!;
  assert.deepEqual(
    [missedOnce.status, missedOnce.missed_runs, missedOnce.resolved_at],
    ["open", 1, null],
    "one miss is not resolved",
  );
  assert.equal(missedOnce.last_run_id, second.result.runId, "it keeps the run that last found it");
  assert.equal(third.written!.resolved, 0);

  const fourth = await run(db, runAt(3));
  const resolved = (await stored(client, `id = '${gone.id}'`))[0]!;
  assert.equal(SESSION_ISSUE_MISSES_TO_RESOLVE, 2);
  assert.deepEqual([resolved.status, resolved.missed_runs], ["resolved", 2]);
  assert.ok(resolved.resolved_at !== null);
  assert.ok(fourth.written!.resolved >= 1);
  // What is still found stays open and unmissed; a resolved row is not counted again.
  const found = await stored(client, `last_run_id = '${fourth.result.runId}'`);
  assert.ok(
    found.length > 0 && found.every((row) => row.status === "open" && row.missed_runs === 0),
  );
  await run(db, runAt(4));
  assert.equal(
    (await stored(client, `id = '${gone.id}'`))[0]!.missed_runs,
    2,
    "a resolved row counts no further miss",
  );

  // The sessions come back: the same row reopens, with its first sighting.
  await client.query(`delete from trace_events where project_id = $1`, [PROJECT_ID]);
  await insertProblemsDemo(client, PROJECT_ID, demo.events);
  const again = await run(db, runAt(5));
  const reopened = (await stored(client, `id = '${gone.id}'`))[0]!;
  assert.deepEqual(
    [reopened.status, reopened.missed_runs, reopened.resolved_at],
    ["open", 0, null],
  );
  assert.equal(reopened.first_seen_at.getTime(), gone.first_seen_at.getTime());
  assert.ok(again.written!.opened >= 1);
  assert.equal((await stored(client)).length, before.length);
});

test("a row a person marked fixed or muted keeps that status, found or missed", async () => {
  const { client, db } = await seeded();
  await run(db, runAt(0));
  const rows = await stored(client);
  const muted = removable(rows);
  // Seen in more sessions than the ones about to be deleted: it is still found afterwards.
  const fixed = rows.find((row) => row.id !== muted.id && row.sessions > 5 + muted.sessions)!;
  assert.ok(fixed && muted);
  await client.query(`update trace_session_issues set status = 'fixed' where id = $1`, [fixed.id]);
  await client.query(`update trace_session_issues set status = 'muted' where id = $1`, [muted.id]);
  await client.query(`delete from trace_events where project_id = $1 and session_id = any($2)`, [
    PROJECT_ID,
    muted.example_session_ids,
  ]);

  const second = await run(db, runAt(1));
  await run(db, runAt(2));
  await run(db, runAt(3));
  const [stillFixed] = await stored(client, `id = '${fixed.id}'`);
  const [stillMuted] = await stored(client, `id = '${muted.id}'`);
  // Found again: its figures follow the reading, its status does not.
  assert.equal(stillFixed!.status, "fixed");
  assert.notEqual(stillFixed!.last_run_id, second.result.runId);
  assert.equal(stillFixed!.missed_runs, 0);
  // Missed three times: a muted row is neither counted nor resolved.
  assert.deepEqual(
    [stillMuted!.status, stillMuted!.missed_runs, stillMuted!.resolved_at],
    ["muted", 0, null],
  );
  assert.equal(second.written!.opened, 0, "neither counts as new");
});

test("a reading cut by the row limit writes what it saw and counts no miss", async () => {
  const { client, db } = await seeded();
  const first = await run(db, runAt(0));
  const all = (await stored(client)).length;
  const input = {
    projectId: PROJECT_ID,
    runId: first.result.runId!,
    window: { start: new Date(ANCHOR_MS - 30 * DAY), end: runAt(1) },
    windowDays: 30,
    now: runAt(1),
  };
  const capped = await storeSessionIssues({ ...input, rowLimit: 300, thresholds: SHOW_ALL }, db);
  assert.equal(capped.capped, true);
  assert.ok(capped.issues > 0 && capped.issues < all);
  assert.equal(capped.resolved, 0);
  assert.equal(
    await count(
      client,
      `select count(*)::int as n from trace_session_issues where missed_runs > 0`,
    ),
    0,
    "the rows it did not reach are not missed",
  );
  assert.equal((await stored(client)).length, all);
});

test("with the flag off nothing is read or written, and the flag is decided for the project's organization", async () => {
  const { client, db } = await seeded();
  let reads = 0;
  const off = await run(db, runAt(0), {
    storeSessionIssues: (organization, input) =>
      storeSessionIssuesWhenEnabled(organization, input, {
        enabled: async () => false,
        store: async (stepInput) => {
          reads += 1;
          return storeSessionIssues({ ...stepInput, thresholds: SHOW_ALL }, db);
        },
      }),
  });
  assert.equal(off.result.outcome, "completed");
  assert.equal(reads, 0);
  assert.equal(await count(client, `select count(*)::int as n from trace_session_issues`), 0);
  // The shared test deps leave the step off too.
  await computeProjectTraceSignals(PROJECT_ID, { trigger: "scheduled" }, jobDeps(db, runAt(1)));
  assert.equal(await count(client, `select count(*)::int as n from trace_session_issues`), 0);

  // On, through the same seam: the organization the job read is the one asked about.
  const asked: unknown[] = [];
  const on = await run(db, runAt(2), {
    storeSessionIssues: (organization, input) =>
      storeSessionIssuesWhenEnabled(organization, input, {
        enabled: async (org) => {
          asked.push(org?.id);
          return true;
        },
        store: (stepInput) => storeSessionIssues(stepInput, db),
      }),
  });
  assert.deepEqual(asked, [ORGANIZATION_ID]);
  assert.equal(on.result.outcome, "completed");
  assert.ok((await count(client, `select count(*)::int as n from trace_session_issues`)) > 0);
});

test("a failure in the step is caught and the signal run still completes; a run over its time budget skips the step", async () => {
  const { client, db } = await seeded();
  const failed = await run(db, runAt(0), {
    storeSessionIssues: async () => {
      throw new Error("canceling statement due to statement timeout");
    },
  });
  assert.equal(failed.result.outcome, "completed");
  assert.equal(
    await count(
      client,
      `select count(*)::int as n from trace_signal_runs where id = '${failed.result.runId}' and status = 'completed'`,
    ),
    1,
  );
  assert.equal(await count(client, `select count(*)::int as n from trace_session_issues`), 0);

  // The clock passes the budget once the run is persisted: the step is skipped, the run stands.
  let calls = 0;
  let ticks = 0;
  const start = runAt(1).getTime();
  const late = await computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "scheduled" },
    {
      ...jobDeps(db, runAt(1), [], {
        storeSessionIssues: async () => {
          calls += 1;
          return null;
        },
      }),
      // The run's own steps read the clock a few times; from the sixth reading on, the budget is spent.
      now: () => {
        ticks += 1;
        return new Date(start + (ticks > 5 ? 10 * HOUR : 0));
      },
      timeBudgetMs: HOUR,
    },
  );
  assert.equal(late.outcome, "completed");
  assert.equal(calls, 0);
});

test("Fixes reads the stored issues, never the events: with the flag on each issue that names a change is a fix, with it off Fixes is as it was (RC-398)", async () => {
  const { client, db } = await seeded();
  await run(db, runAt(0));
  const organization = await organizationOf(db);
  const load = (enabled: boolean) =>
    loadFixes({
      projectId: PROJECT_ID,
      organization,
      now: runAt(0),
      deps: { db: db as unknown as BoundReadDb, sessionIssuesEnabled: async () => enabled },
    });

  const open = await listOpenSessionIssues(PROJECT_ID, db as unknown as BoundReadDb);
  assert.equal(open.length, (await stored(client)).length);
  const withChange = open.filter((issue) => sessionIssueFixKind(issue) !== null);
  assert.ok(
    withChange.length > 0 && withChange.length < open.length,
    "the demo holds issues that name a change and issues that do not",
  );

  const on = await load(true);
  assert.deepEqual(on.failed, []);
  const fixes = on.open.filter((fix) => fix.source === "session");
  assert.ok(fixes.length > 0 && fixes.length <= withChange.length);
  // Every issue that names a change opens a fix, by its stored id.
  for (const issue of withChange)
    assert.ok(
      on.open.some(
        (fix) => fix.id === `session:${issue.id}` || fix.aliases.includes(`session:${issue.id}`),
      ),
      `${issue.kind}:${issue.subjectKey}`,
    );
  for (const fix of fixes) {
    assert.equal(fix.group, "tools");
    // A run of searches is about no tool yet: every other fix names its tool as a pin.
    assert.ok(fix.subject.tools.length > 0 || fix.kind === "build", "its tool as a pin");
    assert.ok(
      fix.detail.source === "session" &&
        fix.detail.changes.length > 0 &&
        fix.detail.figures.length >= 3,
    );
    assert.match(
      fix.issues[0]!.href,
      new RegExp(`^/project/${PROJECT_ID}/health/session-issues\\?days=90&peek=`),
    );
  }
  // The events can go: Fixes reads the stored rows.
  await client.query(`delete from trace_events where project_id = $1`, [PROJECT_ID]);
  assert.deepEqual(
    (await load(true)).open.map((fix) => fix.id),
    on.open.map((fix) => fix.id),
  );

  // Flag off: no session fix, and the list is what it is with nothing stored.
  const off = await load(false);
  assert.equal(
    off.open.some((fix) => fix.source === "session"),
    false,
  );
  assert.deepEqual(off.failed, []);
  assert.deepEqual(
    off.open,
    on.open.filter((fix) => fix.source !== "session"),
  );

  // The stored rows unreadable: their fixes are lost and said so, the rest still renders.
  await client.exec(`alter table trace_session_issues rename to trace_session_issues_gone`);
  const broken = await load(true);
  assert.deepEqual(broken.failed, ["session"]);
  assert.deepEqual(broken.open, off.open);
  assert.deepEqual((await load(false)).failed, [], "off, the table is not read at all");
  await client.exec(`alter table trace_session_issues_gone rename to trace_session_issues`);
});

test("Fixes decides the switch itself: with nothing set no session issue is a fix, with provenFixes and healthSessionIssues both on they are", async () => {
  const { db } = await seeded();
  await run(db, runAt(0));
  const organization = await organizationOf(db);
  const flags = (on: { provenFixes?: boolean; healthSessionIssues?: boolean }) => ({
    config: resolveConfig({ override: { flags: on } }),
    edition: "Ratel",
    port: undefined,
  });
  // The loader's own gate over a deployment's configuration, as every caller of `loadFixes` gets it.
  const load = (on: Parameters<typeof flags>[0]) =>
    loadFixes({
      projectId: PROJECT_ID,
      organization,
      now: runAt(0),
      deps: {
        db: db as unknown as BoundReadDb,
        sessionIssuesEnabled: (org) => sessionFixesEnabled(org, flags(on)),
        provenFixesEnabled: async () => false,
      },
    });
  const unset = await load({});
  assert.equal(
    unset.open.some((fix) => fix.source === "session"),
    false,
    "issues are stored, and none is shown",
  );
  assert.deepEqual(unset.failed, []);
  assert.equal(unset.measured, undefined);
  for (const one of [{ provenFixes: true }, { healthSessionIssues: true }]) {
    assert.deepEqual((await load(one)).open, unset.open, JSON.stringify(one));
  }
  const both = await load({ provenFixes: true, healthSessionIssues: true });
  assert.ok(both.open.some((fix) => fix.source === "session"));
  assert.deepEqual(
    both.open.filter((fix) => fix.source !== "session"),
    unset.open,
    "the other fixes are the same either way",
  );
});

test("dismissing a session issue's fix archives its fix (the issue stays open) and marking it applied sets it fixed; both leave Fixes and stay decided (RC-398, RC-2064)", async () => {
  const { client, db } = await seeded();
  await run(db, runAt(0));
  const open = (await listOpenSessionIssues(PROJECT_ID, db as unknown as BoundReadDb)).filter(
    (issue) => sessionIssueFixKind(issue) !== null,
  );
  const [dismissed, applied, untouched] = open;
  assert.ok(dismissed && applied && untouched);

  assert.equal(await decideSessionIssues(PROJECT_ID, [dismissed.id], "dismissed", runAt(0), db), 1);
  assert.equal(
    await decideSessionIssues(PROJECT_ID, [applied.id, applied.id], "applied", runAt(0), db),
    1,
    "the same id twice is one row",
  );
  assert.deepEqual(
    (
      await client.query<{ status: string; fix_archived: boolean }>(
        `select status, fix_archived_at is not null as fix_archived from trace_session_issues where id in ('${dismissed.id}', '${applied.id}') order by status, fix_archived`,
      )
    ).rows.map((row) => `${row.status}${row.fix_archived ? "+fix_archived" : ""}`),
    ["fixed", "open+fix_archived"],
  );
  // Decided once: a second click, or the other decision, changes nothing.
  assert.equal(await decideSessionIssues(PROJECT_ID, [dismissed.id], "applied", runAt(0), db), 0);
  assert.equal(await decideSessionIssues(PROJECT_ID, [applied.id], "dismissed", runAt(0), db), 0);
  // Another project cannot decide this project's issue.
  assert.equal(
    await decideSessionIssues(
      "33333333-3333-4333-8333-333333333333",
      [untouched.id],
      "dismissed",
      runAt(0),
      db,
    ),
    0,
  );
  assert.equal((await stored(client, `id = '${untouched.id}'`))[0]!.status, "open");

  const left = await listOpenSessionIssues(PROJECT_ID, db as unknown as BoundReadDb);
  assert.ok(!left.some((issue) => issue.id === dismissed.id || issue.id === applied.id));
  assert.ok(left.some((issue) => issue.id === untouched.id));

  // The next reading finds both again and leaves them as decided.
  await run(db, runAt(1));
  assert.deepEqual(
    (
      await client.query<{ status: string; fix_archived: boolean }>(
        `select status, fix_archived_at is not null as fix_archived from trace_session_issues where id in ('${dismissed.id}', '${applied.id}') order by status, fix_archived`,
      )
    ).rows.map((row) => `${row.status}${row.fix_archived ? "+fix_archived" : ""}`),
    ["fixed", "open+fix_archived"],
  );
  assert.ok(
    !(await listOpenSessionIssues(PROJECT_ID, db as unknown as BoundReadDb)).some(
      (issue) => issue.id === dismissed.id || issue.id === applied.id,
    ),
  );
});

test("each run measures the applied fixes Fixes lists that were read longest ago, so none keeps old figures", async () => {
  const { client, db } = await seeded();
  await run(db, runAt(0));
  const read = db as unknown as BoundReadDb;
  const ids = (await listOpenSessionIssues(PROJECT_ID, read)).slice(0, 3).map((issue) => issue.id);
  assert.equal(ids.length, 3);
  assert.equal(await decideSessionIssues(PROJECT_ID, ids, "applied", runAt(0), db), 3);
  const input = (now: Date) => ({
    projectId: PROJECT_ID,
    runId: "run",
    window: { start: runAt(0), end: now },
    windowDays: 7,
    now,
  });
  // One fix measured per run, of the three listed: three runs read each once.
  const limits = { listed: 3, measured: 1 };
  for (const day of [1, 2, 3]) {
    await measureAppliedFixes(input(runAt(day)), [], runAt(0).getTime(), db, limits);
  }
  const readAt = await client.query<{ read_at: string | null }>(
    `select fix_after->>'readAt' as read_at from trace_session_issues where id in (${ids.map((id) => `'${id}'`).join(",")})`,
  );
  assert.deepEqual(
    readAt.rows.map((row) => row.read_at).sort(),
    [1, 2, 3].map((day) => runAt(day).toISOString()),
  );
});

test("a fix marked applied on an issue read over fewer days than its window keeps those days as its rate before", async () => {
  const { client, db } = await seeded();
  await run(db, runAt(0));
  const read = db as unknown as BoundReadDb;
  const target = (await listOpenSessionIssues(PROJECT_ID, read)).find(
    (issue) => issue.kind === "error_group" && sessionIssueFixKind(issue) !== null,
  )!;
  assert.ok(target);
  // A run cut by the row limit read only the newest 2 days of the window.
  await client.query(
    `update trace_session_issues set metrics = metrics || '{"coveredDays": 2}'::jsonb where id = '${target.id}'`,
  );
  assert.equal(await decideSessionIssues(PROJECT_ID, [target.id], "applied", runAt(0), db), 1);
  const [applied] = await listAppliedSessionIssues(PROJECT_ID, read);
  assert.equal(applied?.baseline?.windowDays, 2);
});

test("each issue is stored with what it wastes and what its error says to change; a fix marked applied is measured by the next readings and can be reopened", async () => {
  const { client, db } = await seeded();
  await run(db, runAt(0));
  const read = db as unknown as BoundReadDb;
  const open = await listOpenSessionIssues(PROJECT_ID, read);

  // What an issue wastes, as the page counts it: counts only, and a share of what the listed issues waste.
  const wasting = open.filter((issue) => issue.waste);
  assert.ok(wasting.length > 0);
  const shares = wasting.reduce((total, issue) => total + issue.waste!.share, 0);
  assert.ok(Math.abs(shares - 1) < 1e-6, `shares add up to ${shares}`);
  for (const issue of wasting)
    assert.ok(
      issue.waste!.calls >= issue.waste!.failedCalls &&
        issue.waste!.share > 0 &&
        issue.waste!.share <= 1,
    );
  // A hint holds names and numbers of the tool's contract, never the message.
  const raw = await client.query<{
    hint: Record<string, unknown> | null;
    waste: Record<string, unknown> | null;
  }>(`select hint, waste from trace_session_issues where project_id = '${PROJECT_ID}'`);
  for (const row of raw.rows) {
    for (const key of Object.keys(row.hint ?? {}))
      assert.ok(["argument", "limit", "tool", "account"].includes(key), key);
    for (const value of Object.values(row.waste ?? {}))
      assert.ok(typeof value !== "string", "a waste is counts");
  }

  // Marked applied: the moment and the issue's figures up to it are kept, and it leaves the open list for the applied one.
  const organization = await organizationOf(db);
  const load = (now: Date) =>
    loadFixes({
      projectId: PROJECT_ID,
      organization,
      now,
      deps: { db: read, sessionIssuesEnabled: async () => true },
    });
  const target = open.find(
    (issue) => issue.kind === "error_group" && sessionIssueFixKind(issue) !== null && issue.waste,
  )!;
  assert.ok(target);
  assert.equal(
    (await load(runAt(0))).open.find(
      (fix) => fix.id === `session:${target.id}` || fix.aliases.includes(`session:${target.id}`),
    )?.effect?.detail,
    "at most, if the change ends the issue",
  );
  assert.equal(await decideSessionIssues(PROJECT_ID, [target.id], "applied", runAt(0), db), 1);
  const [applied] = await listAppliedSessionIssues(PROJECT_ID, read);
  assert.ok(applied);
  assert.deepEqual(
    [applied.issue.id, applied.fixedAt, applied.after],
    [target.id, runAt(0).getTime(), null],
  );
  // Its rate before is over the days since it was first seen, never more than the window.
  const seenDays = Math.min(
    target.windowDays,
    Math.max(1, Math.ceil((runAt(0).getTime() - target.firstSeenAt) / DAY)),
  );
  assert.deepEqual(applied.baseline, {
    times: target.occurrences,
    calls: target.calls,
    sessions: target.sessions,
    windowDays: seenDays,
  });
  const early = await load(runAt(0));
  assert.equal(
    early.open.some((fix) => fix.id === `session:${target.id}`),
    false,
  );
  const waiting = early.measured?.find((fix) => fix.id === `session:${target.id}`);
  assert.ok(waiting && waiting.detail.source === "session");
  assert.deepEqual(
    [waiting.status, waiting.actions.reopen, waiting.detail.measured?.verdict],
    ["applied", true, "early"],
  );

  // Eight days on with no new failure: the reading since the change finds none, and the fix is working.
  await run(db, runAt(8));
  const [measured] = await listAppliedSessionIssues(PROJECT_ID, read);
  assert.deepEqual([measured!.after?.times, measured!.after?.days], [0, 8]);
  const later = (await load(runAt(8))).measured?.find((fix) => fix.id === `session:${target.id}`);
  assert.ok(later && later.detail.source === "session");
  assert.equal(later.detail.measured?.verdict, "working");
  assert.equal((await stored(client, `id = '${target.id}'`))[0]!.status, "fixed");

  // A fix applied before the window's events is measured over them: the issue still happens, and it says so.
  await client.query(`update trace_session_issues set fixed_at = $1 where id = $2`, [
    new Date(ANCHOR_MS - 60 * DAY).toISOString(),
    target.id,
  ]);
  await run(db, runAt(9));
  const [old] = await listAppliedSessionIssues(PROJECT_ID, read);
  assert.ok(old!.after!.times > 0 && old!.after!.days >= 7);

  // Reopened: open again, its measurement dropped; only an applied fix can be.
  assert.equal(await reopenSessionIssues(PROJECT_ID, [target.id, target.id], runAt(9), db), 1);
  assert.equal(await reopenSessionIssues(PROJECT_ID, [target.id], runAt(9), db), 0);
  assert.deepEqual(await listAppliedSessionIssues(PROJECT_ID, read), []);
  assert.ok(
    (await listOpenSessionIssues(PROJECT_ID, read)).some((issue) => issue.id === target.id),
  );
  const reopened = await load(runAt(9));
  assert.ok(
    reopened.open.some(
      (fix) => fix.id === `session:${target.id}` || fix.aliases.includes(`session:${target.id}`),
    ),
  );
  assert.deepEqual(reopened.measured, []);
});

test.after(async () => {
  await Promise.all(opened.map((client) => client.close()));
});

test("a fix applied on an issue with a target keeps that target and later readings read the same number, not whether the issue was found again", async () => {
  const { client, db } = await seeded();
  // The evidence check on, as in production, with every issue large enough for a row.
  const proven = {
    storeSessionIssues: async (
      _organization: unknown,
      input: Parameters<typeof storeSessionIssues>[0],
    ) =>
      storeSessionIssues(
        {
          ...input,
          thresholds: { ...SHOW_ALL, importantMinCalls: 1, importantReach: 0 },
          requireEvidence: true,
        },
        db,
      ),
  };
  await run(db, runAt(0), proven);
  const read = db as unknown as BoundReadDb;
  const issue = (await listOpenSessionIssues(PROJECT_ID, read)).find(
    (one) =>
      one.kind === "error_group" &&
      one.error &&
      !one.error.noDetail &&
      typeof one.metrics.toolCalls === "number",
  )!;
  assert.ok(issue, "the demo has an error whose message names its cause");
  assert.equal(await decideSessionIssues(PROJECT_ID, [issue.id], "applied", runAt(0), db), 1);
  const [applied] = await listAppliedSessionIssues(PROJECT_ID, read);
  const target = applied!.baseline!.target!;
  assert.deepEqual(target.spec, {
    read: "message_share",
    toolId: issue.toolIds[0],
    errorKey: issue.error!.key,
  });
  assert.ok(target.now > 0 && target.unit === "share");

  // Eight days on, no call of the tool since: nothing to read, and it says so. Before, this read "Working".
  await run(db, runAt(8), proven);
  const [waiting] = await listAppliedSessionIssues(PROJECT_ID, read);
  assert.equal(waiting!.after!.target, null);
  assert.equal(measureFix(waiting!.baseline, waiting!.after).verdict, "early");

  // Applied before the window's events: the same number is read over them, from the calls it is about.
  await client.query(`update trace_session_issues set fixed_at = $1 where id = $2`, [
    new Date(ANCHOR_MS - 60 * DAY).toISOString(),
    issue.id,
  ]);
  await run(db, runAt(9), proven);
  const [old] = await listAppliedSessionIssues(PROJECT_ID, read);
  assert.ok(old!.after!.target && old!.after!.target.base > 0 && old!.after!.target.value > 0);
  assert.equal(
    Math.round(old!.after!.target!.value * 1000),
    Math.round(target.now * 1000),
    "the same events read the same number",
  );
  assert.equal(measureFix(old!.baseline, old!.after).target?.measure, target.measure);
});
