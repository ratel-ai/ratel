import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { buildProblemsDemo } from "@/lib/console/seed/problems-demo";
import { insertProblemsDemo } from "@/lib/console/seed/problems-demo-store";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  type Db,
  jobDeps,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { setSignalDismissed } from "@/lib/readings/trace-signals/signals/queries";
import {
  restoreDismissedProposal,
  transitionProposal,
} from "@/lib/synthesis/match-quality/queries";
import { dismissCraftProposal, restoreCraftProposal } from "@/lib/synthesis/tool-crafter/queries";
import { listJudgeCandidates } from "@/lib/views/health/issue-judge/store";
import { readProblemsPage } from "@/lib/views/health/session-issues/page-load";
import { DEFAULT_PROBLEMS_QUERY } from "@/lib/views/health/session-issues/paths";
import { storeSessionIssues } from "@/lib/views/health/session-issues/store";
import {
  decideSessionIssues,
  listArchivedSessionIssues,
  listOpenSessionIssues,
  readArchivedIssueKeys,
  restoreSessionIssueFixes,
  setSessionIssueArchivedBySubject,
  setSessionIssuesArchived,
} from "@/lib/views/health/session-issues/stored";
import { type ArchiveDeps, REPLACED_MESSAGE, setFixArchived, setIssueArchived } from "./archive";
import { loadArchivedFixes } from "./archived";
import { sessionIssueFixKind } from "./session-issues";

/**
 * Archive and put back (RC-2064), on pglite over the session issues demo: each of the five objects
 * returns to where it stood, a signal run in between keeps the marks and deletes nothing, a draft a
 * newer reading replaced is not put back, and with the switch off nothing new is allowed while
 * "Dismiss" still hides a fix.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ANCHOR_MS = Date.UTC(2026, 10, 9, 12);
const runAt = (day: number) => new Date(ANCHOR_MS + HOUR + day * DAY);
const demo = buildProblemsDemo({ anchorMs: ANCHOR_MS });
const SHOW_ALL = { ...resolveProblemThresholds({}), minIssueSessions: 1 };
const USER = "user_archive_test";

const opened: PGlite[] = [];
after(async () => {
  for (const client of opened) await client.close();
});

async function seeded(): Promise<{ client: PGlite; db: Db }> {
  const { client, db } = await setupDb();
  opened.push(client);
  await insertProblemsDemo(client, PROJECT_ID, demo.events);
  await computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "scheduled" },
    jobDeps(db, new Date(ANCHOR_MS)),
  );
  return { client, db };
}

/** One signal run at `now` with the store step on. */
async function run(db: Db, now: Date) {
  return computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "scheduled" },
    jobDeps(db, now, [], {
      storeSessionIssues: (_organization, input) =>
        storeSessionIssues({ ...input, thresholds: SHOW_ALL, requireEvidence: false }, db),
    }),
  );
}

/** The live writes, bound to the test database. */
function deps(db: Db): ArchiveDeps {
  return {
    setSessionIssuesArchived: (p, ids, archived, by, now) =>
      setSessionIssuesArchived(p, ids, archived, by, now, db),
    setSessionIssueArchivedBySubject: (p, issue, archived, by, now) =>
      setSessionIssueArchivedBySubject(p, issue, archived, by, now, db),
    setSignalDismissed: (input) => setSignalDismissed(input, db),
    decideSessionIssues: (p, ids, decision, now) => decideSessionIssues(p, ids, decision, now, db),
    restoreSessionIssueFixes: (p, ids, now) => restoreSessionIssueFixes(p, ids, now, db),
    dismissCraftProposal: (p, id, now) => dismissCraftProposal(p, id, now, db),
    restoreCraftProposal: (p, id, now) => restoreCraftProposal(p, id, now, db),
    dismissRewrite: (_p, id) => transitionProposal(id, "pending", "dismissed", {}, db),
    restoreRewrite: (p, id, _db, now) => restoreDismissedProposal(p, id, db, now),
  };
}

const row = async (client: PGlite, table: string, id: string) =>
  (await client.query<Record<string, unknown>>(`select * from ${table} where id = $1`, [id]))
    .rows[0]!;

/** A row's columns that a person's archive does not touch, to compare before and after. */
const kept = (r: Record<string, unknown>) => {
  const { updated_at: _u, archived_at: _a, archived_by: _b, fix_archived_at: _f, ...rest } = r;
  return rest;
};

async function draftRun(client: PGlite, createdAt: string): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `insert into tool_craft_runs (project_id, trigger, status, created_at) values ($1, 'manual', 'crafted', $2) returning id`,
    [PROJECT_ID, createdAt],
  );
  return rows[0]!.id;
}

async function draft(client: PGlite, runId: string, createdAt: string, tools: string[]) {
  const { rows } = await client.query<{ id: string }>(
    `insert into tool_craft_proposals (run_id, project_id, kind, source_tool_ids, source_definitions, crafted, rationale, evidence, created_at)
     values ($1, $2, 'merge', $3, '[]', '[]', 'r', '{}', $4) returning id`,
    [runId, PROJECT_ID, tools, createdAt],
  );
  return rows[0]!.id;
}

async function rewrite(client: PGlite, entryId: string, createdAt: string, status = "pending") {
  const { rows: runs } = await client.query<{ id: string }>(
    `insert into match_quality_runs (project_id, experiment_name, trigger, status, window_days, window_start, window_end)
     values ($1, 'default', 'manual', 'completed', 7, now(), now()) returning id`,
    [PROJECT_ID],
  );
  const { rows } = await client.query<{ id: string }>(
    `insert into match_quality_proposals (run_id, project_id, entry_id, entry_name, status, current_searchable, current_source, proposed_searchable, rationale, evidence, preview, created_at)
     values ($1, $2, $3, $3, $4, 'a', 'description', 'b', 'r', '{}', '{}', $5) returning id`,
    [runs[0]!.id, PROJECT_ID, entryId, status, createdAt],
  );
  return rows[0]!.id;
}

test("archive then put back returns each of the five objects to where it stood, and a signal run in between keeps the marks and deletes nothing", async () => {
  const { client, db } = await seeded();
  await run(db, runAt(0));
  const read = db as unknown as BoundReadDb;
  const open = (await listOpenSessionIssues(PROJECT_ID, read)).filter(
    (issue) => sessionIssueFixKind(issue) !== null,
  );
  const [issue, fixed] = open;
  assert.ok(issue && fixed);
  // An Agent health issue of a kind that is not "slow by design": archiving takes every kind.
  const [signal] = (
    await client.query<{ id: string; status: string }>(
      `insert into trace_signals (project_id, kind, subject_kind, subject_key, severity, impact, n, first_seen_at, last_seen_at)
       values ($1, 'dead_tool', 'tool', 'tool:search', 0.5, 0.5, 10, now(), now()) returning id, status`,
      [PROJECT_ID],
    )
  ).rows;
  assert.ok(signal);
  const runId = await draftRun(client, "2026-11-01T00:00:00Z");
  const drafted = await draft(client, runId, "2026-11-01T00:00:00Z", ["a", "b"]);
  const rewritten = await rewrite(client, "tool:search", "2026-11-01T00:00:00Z");

  const before = {
    issue: await row(client, "trace_session_issues", issue.id),
    fixed: await row(client, "trace_session_issues", fixed.id),
    signal: await row(client, "trace_signals", signal.id),
    drafted: await row(client, "tool_craft_proposals", drafted),
    rewritten: await row(client, "match_quality_proposals", rewritten),
  };
  const base = { projectId: PROJECT_ID, enabled: true, by: USER, now: runAt(0) };
  const d = deps(db);

  assert.deepEqual(
    await setIssueArchived(
      { ...base, archived: true, ref: { kind: "session_issue", issueIds: [issue.id] } },
      d,
    ),
    { ok: true, changed: 1 },
  );
  assert.deepEqual(
    await setIssueArchived(
      { ...base, archived: true, ref: { kind: "health_issue", signalId: signal.id } },
      d,
    ),
    { ok: true, changed: 1 },
  );
  assert.deepEqual(
    await setFixArchived(
      { ...base, archived: true, ref: { kind: "session_fix", issueIds: [fixed.id] } },
      d,
    ),
    { ok: true, changed: 1 },
  );
  assert.deepEqual(
    await setFixArchived(
      { ...base, archived: true, ref: { kind: "drafted_fix", proposalId: drafted } },
      d,
    ),
    { ok: true, changed: 1 },
  );
  assert.deepEqual(
    await setFixArchived(
      { ...base, archived: true, ref: { kind: "rewrite", proposalId: rewritten } },
      d,
    ),
    { ok: true, changed: 1 },
  );
  // A second archive of the same thing changes nothing.
  assert.equal(
    (
      await setIssueArchived(
        { ...base, archived: true, ref: { kind: "session_issue", issueIds: [issue.id] } },
        d,
      )
    ).ok,
    false,
  );

  // Archived: off Fixes and the judge's list, in the archived list.
  const left = await listOpenSessionIssues(PROJECT_ID, read);
  assert.ok(!left.some((one) => one.id === issue.id || one.id === fixed.id));
  assert.ok(!(await listJudgeCandidates(PROJECT_ID, db)).some((c) => c.input.id === issue.id));
  const archived = await listArchivedSessionIssues(PROJECT_ID, read);
  assert.deepEqual(
    archived
      .map((one) => [one.issue.id, one.archivedAt !== null, one.fixArchivedAt !== null])
      .sort(),
    [
      [issue.id, true, false],
      [fixed.id, false, true],
    ].sort(),
  );

  // Two signal runs, the second past the miss limit for anything not found: the marks stay, nothing is deleted or reopened.
  const marks = async () =>
    (
      await client.query(
        `select id, status, archived_at, archived_by, fix_archived_at from trace_session_issues where id = any($1) order by id`,
        [[issue.id, fixed.id]],
      )
    ).rows;
  const marked = await marks();
  const count = async () =>
    (await client.query<{ n: number }>(`select count(*)::int as n from trace_session_issues`))
      .rows[0]!.n;
  const rowsBefore = await count();
  await run(db, runAt(1));
  await run(db, runAt(2));
  assert.deepEqual(await marks(), marked);
  assert.ok((await count()) >= rowsBefore);
  assert.equal((await row(client, "trace_signals", signal.id)).status, "muted");

  // Put back: each returns to where it stood.
  const back = { ...base, archived: false, now: runAt(2) };
  assert.deepEqual(
    await setIssueArchived({ ...back, ref: { kind: "session_issue", issueIds: [issue.id] } }, d),
    { ok: true, changed: 1 },
  );
  assert.deepEqual(
    await setIssueArchived({ ...back, ref: { kind: "health_issue", signalId: signal.id } }, d),
    { ok: true, changed: 1 },
  );
  assert.deepEqual(
    await setFixArchived({ ...back, ref: { kind: "session_fix", issueIds: [fixed.id] } }, d),
    { ok: true, changed: 1 },
  );
  assert.deepEqual(
    await setFixArchived({ ...back, ref: { kind: "drafted_fix", proposalId: drafted } }, d),
    { ok: true, changed: 1 },
  );
  assert.deepEqual(
    await setFixArchived({ ...back, ref: { kind: "rewrite", proposalId: rewritten } }, d),
    { ok: true, changed: 1 },
  );

  const afterIssue = await row(client, "trace_session_issues", issue.id);
  const afterFixed = await row(client, "trace_session_issues", fixed.id);
  for (const [was, now] of [
    [before.issue, afterIssue],
    [before.fixed, afterFixed],
  ] as const) {
    assert.equal(now.status, was.status);
    assert.equal(now.archived_at, null);
    assert.equal(now.archived_by, null);
    assert.equal(now.fix_archived_at, null);
  }
  const s = await row(client, "trace_signals", signal.id);
  assert.equal(s.status, before.signal.status);
  assert.deepEqual(kept(await row(client, "tool_craft_proposals", drafted)), kept(before.drafted));
  assert.deepEqual(
    kept(await row(client, "match_quality_proposals", rewritten)),
    kept(before.rewritten),
  );
  const listed = await listOpenSessionIssues(PROJECT_ID, read);
  assert.ok(listed.some((one) => one.id === issue.id));
  assert.ok(listed.some((one) => one.id === fixed.id));
  assert.deepEqual(await listArchivedSessionIssues(PROJECT_ID, read), []);
});

test("an archived issue is kept whole while archived: its figures are not changed by archiving", async () => {
  const { client, db } = await seeded();
  await run(db, runAt(0));
  const [issue] = await listOpenSessionIssues(PROJECT_ID, db as unknown as BoundReadDb);
  assert.ok(issue);
  const was = await row(client, "trace_session_issues", issue.id);
  await setSessionIssuesArchived(PROJECT_ID, [issue.id], true, USER, runAt(0), db);
  const now = await row(client, "trace_session_issues", issue.id);
  assert.deepEqual(kept(now), kept(was));
  assert.equal(now.archived_by, USER);
  // Another project cannot archive or put back this project's issue.
  assert.deepEqual(
    await setSessionIssuesArchived(
      "33333333-3333-4333-8333-333333333333",
      [issue.id],
      false,
      USER,
      runAt(0),
      db,
    ),
    [],
  );
});

test("a draft or a rewrite a newer reading replaced is not put back, and says why", async () => {
  const { client, db } = await seeded();
  const d = deps(db);
  const base = { projectId: PROJECT_ID, enabled: true, by: USER, now: runAt(0) };

  const oldRun = await draftRun(client, "2026-11-01T00:00:00Z");
  const old = await draft(client, oldRun, "2026-11-01T00:00:00Z", ["a", "b"]);
  // Another draft of the same change in the same run goes with it, both ways.
  const twin = await draft(client, oldRun, "2026-11-01T00:00:00Z", ["b", "a"]);
  assert.equal(
    (
      await setFixArchived(
        { ...base, archived: true, ref: { kind: "drafted_fix", proposalId: old } },
        d,
      )
    ).ok,
    true,
  );
  assert.equal((await row(client, "tool_craft_proposals", twin)).status, "dismissed");
  assert.equal(
    (
      await setFixArchived(
        { ...base, archived: false, ref: { kind: "drafted_fix", proposalId: old } },
        d,
      )
    ).ok,
    true,
  );
  assert.equal((await row(client, "tool_craft_proposals", twin)).status, "pending");
  await setFixArchived(
    { ...base, archived: true, ref: { kind: "drafted_fix", proposalId: old } },
    d,
  );
  const newRun = await draftRun(client, "2026-11-05T00:00:00Z");
  await draft(client, newRun, "2026-11-05T00:00:00Z", ["c"]);
  assert.deepEqual(
    await setFixArchived(
      { ...base, archived: false, ref: { kind: "drafted_fix", proposalId: old } },
      d,
    ),
    { ok: false, reason: "replaced", message: REPLACED_MESSAGE },
  );
  assert.equal((await row(client, "tool_craft_proposals", old)).status, "dismissed");

  const oldRewrite = await rewrite(client, "tool:find", "2026-11-01T00:00:00Z", "dismissed");
  await rewrite(client, "tool:find", "2026-11-05T00:00:00Z");
  assert.deepEqual(
    await setFixArchived(
      { ...base, archived: false, ref: { kind: "rewrite", proposalId: oldRewrite } },
      d,
    ),
    { ok: false, reason: "replaced", message: REPLACED_MESSAGE },
  );
  assert.equal((await row(client, "match_quality_proposals", oldRewrite)).status, "dismissed");
  // Not archived: nothing to put back.
  const pending = await rewrite(client, "tool:other", "2026-11-05T00:00:00Z");
  const notArchived = await setFixArchived(
    { ...base, archived: false, ref: { kind: "rewrite", proposalId: pending } },
    d,
  );
  assert.equal(notArchived.ok ? null : notArchived.reason, "unchanged");
});

test("with the switch off, archiving and putting back are refused and change nothing; Dismiss still hides a session fix", async () => {
  const { client, db } = await seeded();
  await run(db, runAt(0));
  const read = db as unknown as BoundReadDb;
  const [issue, other] = (await listOpenSessionIssues(PROJECT_ID, read)).filter(
    (one) => sessionIssueFixKind(one) !== null,
  );
  assert.ok(issue && other);
  const off = { projectId: PROJECT_ID, enabled: false, by: USER, now: runAt(0), archived: true };
  const d = deps(db);
  for (const result of [
    await setIssueArchived({ ...off, ref: { kind: "session_issue", issueIds: [issue.id] } }, d),
    await setFixArchived({ ...off, ref: { kind: "session_fix", issueIds: [issue.id] } }, d),
    await setFixArchived(
      { ...off, archived: false, ref: { kind: "session_fix", issueIds: [issue.id] } },
      d,
    ),
  ])
    assert.equal(result.ok ? null : result.reason, "forbidden");
  assert.equal((await row(client, "trace_session_issues", issue.id)).archived_at, null);

  // "Dismiss" as before: one row, off Fixes, the issue stays open, and a second click is a no-op.
  assert.equal(await decideSessionIssues(PROJECT_ID, [other.id], "dismissed", runAt(0), db), 1);
  assert.equal(await decideSessionIssues(PROJECT_ID, [other.id], "dismissed", runAt(0), db), 0);
  const dismissed = await row(client, "trace_session_issues", other.id);
  assert.equal(dismissed.status, "open");
  assert.ok(dismissed.fix_archived_at);
  assert.equal(dismissed.archived_at, null);
  assert.ok(!(await listOpenSessionIssues(PROJECT_ID, read)).some((one) => one.id === other.id));
  await run(db, runAt(1));
  assert.ok(!(await listOpenSessionIssues(PROJECT_ID, read)).some((one) => one.id === other.id));
});

test("an issue the page lists with no stored row is archived (a placeholder row is stored), kept by a signal run, and put back", async () => {
  const { client, db } = await seeded();
  const d = deps(db);
  const base = { projectId: PROJECT_ID, enabled: true, by: USER, now: runAt(0) };
  const ref = {
    kind: "session_issue" as const,
    issueKind: "error_group",
    subjectKey: "never_stored|abc",
  };
  assert.deepEqual(await setIssueArchived({ ...base, archived: true, ref }, d), {
    ok: true,
    changed: 1,
  });
  assert.deepEqual(
    [...(await readArchivedIssueKeys(PROJECT_ID, db as unknown as BoundReadDb)).keys()],
    ["error_group:never_stored|abc"],
  );
  // The placeholder is not a fix and is not judged.
  assert.ok(
    !(await listOpenSessionIssues(PROJECT_ID, db as unknown as BoundReadDb)).some(
      (one) => one.subjectKey === "never_stored|abc",
    ),
  );
  await run(db, runAt(0));
  assert.equal(
    (await readArchivedIssueKeys(PROJECT_ID, db as unknown as BoundReadDb)).size,
    1,
    "a signal run keeps it archived",
  );
  assert.deepEqual(await setIssueArchived({ ...base, archived: false, ref }, d), {
    ok: true,
    changed: 1,
  });
  const left = await client.query(
    `select 1 from trace_session_issues where subject_key = 'never_stored|abc'`,
  );
  assert.equal(left.rows.length, 0, "the placeholder goes with put back");
  // A stored issue archived by its subject keeps its row on put back.
  const [stored] = await listOpenSessionIssues(PROJECT_ID, db as unknown as BoundReadDb);
  assert.ok(stored);
  const byKey = {
    kind: "session_issue" as const,
    issueKind: stored.kind,
    subjectKey: stored.subjectKey,
  };
  assert.equal((await setIssueArchived({ ...base, archived: true, ref: byKey }, d)).ok, true);
  assert.equal((await setIssueArchived({ ...base, archived: false, ref: byKey }, d)).ok, true);
  assert.equal((await row(client, "trace_session_issues", stored.id)).archived_at, null);
  // A kind that does not exist is refused.
  const bad = await setIssueArchived(
    { ...base, archived: true, ref: { kind: "session_issue", issueKind: "nope", subjectKey: "x" } },
    d,
  );
  assert.equal(bad.ok ? null : bad.reason, "invalid");
});

test("Fixes' Archived list reads each kind once; the page read leaves an archived issue out and lists it apart", async () => {
  const { client, db } = await seeded();
  await run(db, runAt(0));
  const read = db as unknown as BoundReadDb;
  const d = deps(db);
  const base = { projectId: PROJECT_ID, enabled: true, by: USER, now: runAt(0), archived: true };
  const [fixed] = (await listOpenSessionIssues(PROJECT_ID, read)).filter(
    (issue) => sessionIssueFixKind(issue) !== null,
  );
  assert.ok(fixed);
  const runId = await draftRun(client, "2026-11-01T00:00:00Z");
  const drafted = await draft(client, runId, "2026-11-01T00:00:00Z", ["a", "b"]);
  await draft(client, runId, "2026-11-01T00:00:00Z", ["b", "a"]);
  const rewritten = await rewrite(client, "tool:search", "2026-11-01T00:00:00Z");
  await setFixArchived({ ...base, ref: { kind: "session_fix", issueIds: [fixed.id] } }, d);
  await setFixArchived({ ...base, ref: { kind: "drafted_fix", proposalId: drafted } }, d);
  await setFixArchived({ ...base, ref: { kind: "rewrite", proposalId: rewritten } }, d);
  const archived = await loadArchivedFixes(PROJECT_ID, read);
  assert.deepEqual(archived.map((fix) => fix.kind).sort(), [
    "drafted_fix",
    "rewrite",
    "session_fix",
  ]);
  assert.ok(archived.every((fix) => fix.title.length > 0 && fix.archivedAt));

  const request = {
    projectId: PROJECT_ID,
    query: { ...DEFAULT_PROBLEMS_QUERY, days: 30 as const },
    now: runAt(0),
    requireEvidence: false,
  };
  const before = await readProblemsPage(read, request);
  const row = before.state === "ready" ? before.list.rows[0] : undefined;
  assert.ok(row);
  assert.equal(before.archived, undefined, "off: nothing of archiving is read");
  await setIssueArchived(
    { ...base, ref: { kind: "session_issue", issueKind: row.kind, subjectKey: row.subjectKey } },
    d,
  );
  const after = await readProblemsPage(read, { ...request, archive: true });
  assert.ok(after.state === "ready" && !after.list.rows.some((one) => one.id === row.id));
  assert.deepEqual(
    after.archived?.map((one) => one.id),
    [row.id],
  );
});
