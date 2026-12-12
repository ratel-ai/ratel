import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { buildProblemsDemo } from "@/lib/console/seed/problems-demo";
import { insertProblemsDemo } from "@/lib/console/seed/problems-demo-store";
import { organizations } from "@/lib/platform/db/test-support";
import { traceSessionIssues } from "@/lib/readings/session-issues/schema";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  type Db,
  jobDeps,
  ORGANIZATION_ID,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import {
  type ArchiveDeps,
  liveArchiveDeps,
  setFixArchived,
  setIssueArchived,
} from "@/lib/views/fixes/archive";
import { loadArchivedFixes } from "@/lib/views/fixes/archived";
import { loadFixes } from "@/lib/views/fixes/load";
import type { Fix } from "@/lib/views/fixes/types";
import { storeSessionIssues } from "@/lib/views/health/session-issues/store";
import {
  decideSessionIssues,
  restoreSessionIssueFixes,
  setSessionIssueArchivedBySubject,
} from "@/lib/views/health/session-issues/stored";
import { readProblemsPage } from "../session-issues/page-load";
import { DEFAULT_PROBLEMS_QUERY, type ProblemsQuery } from "../session-issues/paths";
import { AGENT_FOUND_KIND } from "./find";
import { sessionIssueFindings, sessionIssueProposals } from "./schema";
import { AGENT_FINDING_MARK, findingMark } from "./shown";
import { readAgentFixes, readAgentFoundRows } from "./store";

/**
 * What the Project Agent found, as the pages read it (RC-2082, `sessionIssueModel`): with the
 * switch off no agent finding, no found issue and no agent fix is read; on, a checked agent
 * finding carries its thread, a found issue its "N of M runs" and no cause until it passes, and
 * a checked agent fix is on Fixes, archives and comes back, after a rule's own fix.
 */

const HOUR = 3_600_000;
const ANCHOR_MS = Date.UTC(2026, 10, 9, 12);
const NOW = new Date(ANCHOR_MS + HOUR);
const QUERY: ProblemsQuery = { ...DEFAULT_PROBLEMS_QUERY, days: 30 };
const COUNTS = { withAnswered: 20, withYes: 17, withoutAnswered: 20, withoutYes: 2 };
const SHOW_ALL = { ...resolveProblemThresholds({}), minIssueSessions: 1 };
const demo = buildProblemsDemo({ anchorMs: ANCHOR_MS });

const opened: PGlite[] = [];
after(async () => {
  for (const client of opened) await client.close();
});

async function seeded(): Promise<{ db: Db }> {
  const { client, db } = await setupDb();
  opened.push(client);
  await insertProblemsDemo(client, PROJECT_ID, demo.events);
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
  return { db };
}

const agentFinding = (
  issueKind: string,
  subjectKey: string,
  threadId: string,
  tier: "supported" | "hypothesis" = "supported",
) => ({
  projectId: PROJECT_ID,
  issueKind,
  subjectKey,
  factsHash: "h",
  verdict: "real",
  problem: "AGENT-WRITTEN problem",
  cause: "AGENT-WRITTEN cause",
  checkQuestion: "Was it so?",
  fix: { what: "AGENT-WRITTEN fix", steps: ["AGENT-WRITTEN step"] },
  model: "project-agent",
  tier,
  checkCounts: tier === "supported" ? COUNTS : null,
  judgedAt: NOW,
  source: "agent",
  threadId,
});

/** An `agent_found` row and its proposal, as `proveProposals` stores them. */
async function foundIssue(db: Db): Promise<{ proposalId: string; rowId: string }> {
  const [proposal] = await db
    .insert(sessionIssueProposals)
    .values({
      projectId: PROJECT_ID,
      title: "AGENT-FOUND title",
      problem: "AGENT-FOUND problem",
      question: "Did the agent repeat its answer?",
      questionHash: "q1",
      groupName: "repeated_work",
      exampleSessionIds: ["s-1"],
      status: "stored",
      asked: 40,
      yesSessionIds: ["s-1", "s-2", "s-3", "s-4", "s-5", "s-6", "s-7"],
    })
    .returning();
  const [row] = await db
    .insert(traceSessionIssues)
    .values({
      projectId: PROJECT_ID,
      kind: AGENT_FOUND_KIND,
      subjectKey: proposal!.id,
      status: "open",
      firstSeenAt: new Date(ANCHOR_MS - HOUR),
      toolIds: [],
      severity: "medium",
      occurrences: 7,
      calls: 0,
      sessions: 7,
      toolMs: 0,
      argsBytes: 0,
      costUsd: null,
      metrics: { readYes: 7, readAsked: 40, group: "repeated_work", lookAt: true },
      exampleSessionIds: ["s-1", "s-2"],
      windowDays: 7,
      lastSeenAt: new Date(ANCHOR_MS),
      missedRuns: 0,
      updatedAt: NOW,
    })
    .returning();
  return { proposalId: proposal!.id, rowId: row!.id };
}

async function fixesOf(db: Db, agent: boolean): Promise<Fix[]> {
  const [org] = await db.select().from(organizations).where(eq(organizations.id, ORGANIZATION_ID));
  const model = await loadFixes({
    projectId: PROJECT_ID,
    organization: org!,
    now: NOW,
    topics: false,
    deps: {
      db,
      sessionIssuesEnabled: async () => true,
      provenFixesEnabled: async () => false,
      agentFixesEnabled: async () => agent,
    },
  });
  return model.open;
}

test("off, no agent finding, found issue or agent fix is read; on, a checked agent finding carries its thread", async () => {
  const { db } = await seeded();
  const before = await readProblemsPage(db, { projectId: PROJECT_ID, query: QUERY, now: NOW });
  const rows = before.state === "ready" ? before.list.rows : [];
  assert.ok(rows.length >= 2);
  const [checked, unchecked] = rows;
  const thread = randomUUID();
  await db
    .insert(sessionIssueFindings)
    .values([
      agentFinding(checked!.kind, checked!.subjectKey, thread),
      agentFinding(unchecked!.kind, unchecked!.subjectKey, randomUUID(), "hypothesis"),
    ]);
  await foundIssue(db);

  // Off: the judge's own read (`findings`) does not see an agent finding either.
  for (const request of [{}, { findings: true }]) {
    const off = await readProblemsPage(db, {
      projectId: PROJECT_ID,
      query: QUERY,
      now: NOW,
      ...request,
    });
    assert.doesNotMatch(JSON.stringify(off), /AGENT-WRITTEN|AGENT-FOUND/);
    assert.equal("found" in off ? off.found : undefined, undefined);
  }
  assert.ok(!(await fixesOf(db, false)).some((fix) => fix.kind === "agent_fix"));
  assert.doesNotMatch(JSON.stringify(await fixesOf(db, false)), /AGENT-WRITTEN/);
  assert.doesNotMatch(JSON.stringify(await loadArchivedFixes(PROJECT_ID, db)), /AGENT-WRITTEN/);

  const on = await readProblemsPage(db, {
    projectId: PROJECT_ID,
    query: QUERY,
    now: NOW,
    agentWork: true,
  });
  const listed = on.state === "ready" ? on.list.rows : [];
  const shown = listed.find((row) => row.id === checked!.id)?.finding;
  assert.equal(shown?.agentThreadId, thread);
  assert.equal(findingMark(shown!), AGENT_FINDING_MARK);
  assert.equal(listed.find((row) => row.id === unchecked!.id)?.finding, undefined);
});

test("a found issue shows N of M runs and no cause or fix until its investigation passes", async () => {
  const { db } = await seeded();
  const { proposalId } = await foundIssue(db);
  const [row] = await readAgentFoundRows(PROJECT_ID, db);
  assert.equal(row?.id, `${AGENT_FOUND_KIND}:${proposalId}`);
  assert.equal(row?.yes, 7);
  assert.equal(row?.asked, 40);
  assert.equal(row?.title, "AGENT-FOUND title");
  assert.equal(row?.group, "repeated_work");
  assert.equal(row?.finding, null);

  const page = await readProblemsPage(db, {
    projectId: PROJECT_ID,
    query: QUERY,
    now: NOW,
    agentWork: true,
  });
  assert.equal(page.state, "ready");
  assert.deepEqual(
    page.found?.map((one) => one.id),
    [`${AGENT_FOUND_KIND}:${proposalId}`],
  );
  // Not in calls nor in the list's rows: it stands apart.
  const listed = page.state === "ready" ? page.list.rows : [];
  assert.ok(!listed.some((one) => one.id.startsWith(`${AGENT_FOUND_KIND}:`)));

  // A Hypothesis finding still shows nothing; a checked one shows with its thread.
  const thread = randomUUID();
  await db
    .insert(sessionIssueFindings)
    .values(agentFinding(AGENT_FOUND_KIND, proposalId, thread, "hypothesis"));
  assert.equal((await readAgentFoundRows(PROJECT_ID, db))[0]?.finding, null);
  await db
    .update(sessionIssueFindings)
    .set({ tier: "supported", checkCounts: COUNTS })
    .where(eq(sessionIssueFindings.subjectKey, proposalId));
  const passed = (await readAgentFoundRows(PROJECT_ID, db))[0]?.finding;
  assert.equal(passed?.cause, "AGENT-WRITTEN cause");
  assert.equal(passed?.agentThreadId, thread);
});

test("a found issue archives and comes back by its proposal's id, as its Archive button and set_issue_archived name it", async () => {
  const { db } = await seeded();
  const { proposalId } = await foundIssue(db);
  const deps: ArchiveDeps = {
    ...liveArchiveDeps(),
    setSessionIssueArchivedBySubject: (projectId, subject, archived, by, now) =>
      setSessionIssueArchivedBySubject(projectId, subject, archived, by, now, db),
  };
  const archive = (archived: boolean, subjectKey = proposalId) =>
    setIssueArchived(
      {
        projectId: PROJECT_ID,
        ref: { kind: "session_issue", issueKind: AGENT_FOUND_KIND, subjectKey },
        archived,
        enabled: true,
        by: "user_1",
        now: NOW,
      },
      deps,
    );
  const archivedAt = async () => (await readAgentFoundRows(PROJECT_ID, db))[0]?.archivedAt ?? null;

  const archived = await archive(true);
  assert.equal(archived.ok, true, JSON.stringify(archived));
  assert.equal(await archivedAt(), NOW.toISOString());
  assert.equal((await archive(false)).ok, true);
  assert.equal(await archivedAt(), null);
  // An id that is not a proposal's is refused.
  assert.equal((await archive(true, "not-an-id")).ok, false);
});

test("a checked agent fix is on Fixes with its investigation, archives and comes back; a rule's fix comes first", async () => {
  const { db } = await seeded();
  const { proposalId, rowId } = await foundIssue(db);
  const thread = randomUUID();
  await db.insert(sessionIssueFindings).values(agentFinding(AGENT_FOUND_KIND, proposalId, thread));

  // A stored issue the rules already have a fix for: its agent finding adds no second fix.
  const ruleFixes = (await fixesOf(db, false)).filter((fix) => fix.source === "session");
  assert.ok(ruleFixes.length > 0, "the demo has a rule's own session fix");
  const ruled = ruleFixes[0]!;
  const [ruledRow] = await db
    .select()
    .from(traceSessionIssues)
    .where(
      and(eq(traceSessionIssues.projectId, PROJECT_ID), eq(traceSessionIssues.id, ruled.sourceId)),
    );
  await db
    .insert(sessionIssueFindings)
    .values(agentFinding(ruledRow!.kind, ruledRow!.subjectKey, randomUUID()));

  const open = await fixesOf(db, true);
  const agentFixes = open.filter((fix) => fix.kind === "agent_fix");
  assert.deepEqual(
    agentFixes.map((fix) => fix.id),
    [`session:${rowId}`],
  );
  assert.equal(open.find((fix) => fix.id === ruled.id)?.kind, ruled.kind);
  const fix = agentFixes[0]!;
  assert.equal(fix.title, "AGENT-WRITTEN fix");
  assert.equal(fix.kindLabel, "Make the agent's fix");
  assert.equal(fix.evidence?.detail, "Seen in 7 sessions · 0 calls");
  assert.ok(fix.detail.source === "session" && fix.detail.agent);
  assert.deepEqual(fix.detail.agent.investigation, {
    label: "See the investigation",
    threadId: thread,
    href: `/project/${PROJECT_ID}/agent?thread=${thread}`,
  });
  assert.equal(fix.detail.agent.mark, AGENT_FINDING_MARK);
  assert.deepEqual(fix.detail.changes, ["AGENT-WRITTEN fix", "AGENT-WRITTEN step"]);

  // Archive through the session fix path, then put back.
  const deps: ArchiveDeps = {
    ...liveArchiveDeps(),
    decideSessionIssues: (projectId, ids, decision, now) =>
      decideSessionIssues(projectId, ids, decision, now, db),
    restoreSessionIssueFixes: (projectId, ids, now) =>
      restoreSessionIssueFixes(projectId, ids, now, db),
  };
  const ref = { kind: "session_fix" as const, issueIds: [rowId] };
  const archived = await setFixArchived(
    { projectId: PROJECT_ID, ref, archived: true, enabled: true, by: "u1", now: NOW },
    deps,
  );
  assert.equal(archived.ok, true);
  assert.ok(!(await fixesOf(db, true)).some((one) => one.id === fix.id));
  assert.ok(!(await readAgentFixes(PROJECT_ID, db)).some((one) => one.rowId === rowId));
  const list = await loadArchivedFixes(PROJECT_ID, db, { agentFixes: true });
  const item = list.find((one) => one.id === fix.id);
  assert.deepEqual(item?.ref, ref);
  assert.equal(item?.label, "Make the agent's fix");
  assert.ok(!(await loadArchivedFixes(PROJECT_ID, db)).some((one) => one.id === fix.id));

  const back = await setFixArchived(
    { projectId: PROJECT_ID, ref, archived: false, enabled: true, by: "u1", now: NOW },
    deps,
  );
  assert.equal(back.ok, true);
  assert.ok((await fixesOf(db, true)).some((one) => one.id === fix.id));
});

test("a rule's signal run never misses or resolves an issue Ratel's agent found", async () => {
  const { db } = await seeded();
  const { rowId } = await foundIssue(db);
  for (const hours of [2, 3, 4])
    await computeProjectTraceSignals(
      PROJECT_ID,
      { trigger: "scheduled" },
      jobDeps(db, new Date(ANCHOR_MS + hours * HOUR), [], {
        storeSessionIssues: (_organization, input) =>
          storeSessionIssues({ ...input, thresholds: SHOW_ALL, requireEvidence: false }, db),
      }),
    );
  const [row] = await db.select().from(traceSessionIssues).where(eq(traceSessionIssues.id, rowId));
  assert.equal(row?.status, "open");
  assert.equal(row?.missedRuns, 0);
});
