import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import { projects } from "@/lib/platform/projects/schema";
import { traceSessionIssues } from "@/lib/readings/session-issues/schema";
import { PROBLEM_GROUPS } from "@/lib/readings/trace-problems/groups";
import type { EvalDb } from "@/lib/views/eval-gate/runs";
import { lockOrganizationSpend, organizationModelSpendSince } from "@/lib/views/eval-gate/store";
import { sessionIssueInput } from "@/lib/views/health/session-issues/stored";
import type { FoundIssueRow } from "./found-rows";
import { factsHash, issueKey, type JudgeAnswer, type JudgeCandidate } from "./judge";
import { MODEL_READ_KIND, type ReadIssueRow, readQuestion } from "./read-questions";
import {
  type SessionIssueFindingRow,
  sessionIssueFindings,
  sessionIssueJudgeCalls,
  sessionIssueProposals,
} from "./schema";
import { type ShownFinding, shownFinding } from "./shown";

type Db = ReturnType<typeof getDb>;

/** Open issues read at most per run, the widest first: the run picks from these. */
const CANDIDATES_READ = 200;
const DAY_MS = 86_400_000;

/** The project's open stored issues the judge can read, the widest first. */
export async function listJudgeCandidates(
  projectId: string,
  db: EvalDb,
): Promise<JudgeCandidate[]> {
  const rows = await db
    .select()
    .from(traceSessionIssues)
    .where(
      and(
        eq(traceSessionIssues.projectId, projectId),
        eq(traceSessionIssues.status, "open"),
        // An archived issue is not judged again, nor one whose fix was archived (dismissed), as before.
        isNull(traceSessionIssues.archivedAt),
        isNull(traceSessionIssues.fixArchivedAt),
      ),
    )
    .orderBy(
      desc(traceSessionIssues.sessions),
      desc(traceSessionIssues.calls),
      traceSessionIssues.id,
    )
    .limit(CANDIDATES_READ);
  return rows.flatMap((row) => {
    const input = sessionIssueInput(row);
    return input ? [{ row, input, hash: factsHash(row) }] : [];
  });
}

/** Each judged issue's facts hash, by `kind:subject`. */
export async function judgedHashes(projectId: string, db: EvalDb): Promise<Map<string, string>> {
  const rows = await db
    .select({
      kind: sessionIssueFindings.issueKind,
      subject: sessionIssueFindings.subjectKey,
      hash: sessionIssueFindings.factsHash,
    })
    .from(sessionIssueFindings)
    .where(eq(sessionIssueFindings.projectId, projectId));
  return new Map(rows.map((row) => [issueKey(row.kind, row.subject), row.hash]));
}

/**
 * Reserve one call's worst case under the organization's daily budget, in the organization lock
 * every reservation takes. Null when the budget refuses it: nothing is written then.
 */
export async function reserveJudgeCall(
  input: {
    projectId: string;
    issueKind: string;
    subjectKey: string;
    purpose?: "judge" | "check" | "investigate";
    model: string;
    worstUsd: number;
    dailyBudgetUsd: number;
    now: Date;
  },
  db: Db,
): Promise<string | null> {
  return db.transaction(async (tx) => {
    if (!(await lockOrganizationSpend(input.projectId, tx))) return null;
    const spent = await organizationModelSpendSince(
      input.projectId,
      new Date(input.now.getTime() - DAY_MS),
      tx,
    );
    if (!(input.worstUsd > 0) || spent + input.worstUsd > input.dailyBudgetUsd) return null;
    const [row] = await tx
      .insert(sessionIssueJudgeCalls)
      .values({
        projectId: input.projectId,
        purpose: input.purpose ?? "judge",
        issueKind: input.issueKind,
        subjectKey: input.subjectKey,
        model: input.model,
        usd: String(input.worstUsd),
        status: "reserved",
        createdAt: input.now,
      })
      .returning({ id: sessionIssueJudgeCalls.id });
    return row?.id ?? null;
  });
}

/** A reserved call made: what it cost, or failed (it keeps its reservation: the provider may have charged it). */
export async function settleJudgeCall(
  id: string,
  outcome: { status: "spent"; usd: number } | { status: "failed" },
  db: EvalDb,
): Promise<void> {
  await db
    .update(sessionIssueJudgeCalls)
    .set(
      outcome.status === "spent"
        ? { status: "spent", usd: String(outcome.usd) }
        : { status: "failed" },
    )
    .where(eq(sessionIssueJudgeCalls.id, id));
}

/** Store one issue's finding; a new one replaces the old. Its tier starts at `hypothesis` until the check runs. */
export async function saveFinding(
  input: {
    projectId: string;
    issueKind: string;
    subjectKey: string;
    factsHash: string;
    answer: JudgeAnswer;
    /** The sessions the judge was shown, by id. */
    readSessionIds: readonly string[];
    model: string;
    spend: { usd: number; inputTokens: number; outputTokens: number } | null;
    now: Date;
    /** For a Project Agent investigation's finding: its thread, the groups, and the Agent health issue. */
    agent?: {
      threadId: string;
      agentGroup: string | null;
      fixedGroup: string | null;
      signalId: string | null;
    };
  },
  db: EvalDb,
): Promise<string> {
  const values = {
    source: input.agent ? "agent" : "judge",
    threadId: input.agent?.threadId ?? null,
    agentGroup: input.agent?.agentGroup ?? null,
    fixedGroup: input.agent?.fixedGroup ?? null,
    signalId: input.agent?.signalId ?? null,
    factsHash: input.factsHash,
    readSessionIds: [...input.readSessionIds],
    verdict: input.answer.verdict,
    problem: input.answer.problem,
    cause: input.answer.cause,
    checkQuestion: input.answer.check,
    fix: input.answer.fix,
    citations: input.answer.citations,
    model: input.model,
    spend: input.spend,
    tier: "hypothesis",
    checkCounts: null,
    judgedAt: input.now,
    updatedAt: input.now,
  };
  const [row] = await db
    .insert(sessionIssueFindings)
    .values({
      projectId: input.projectId,
      issueKind: input.issueKind,
      subjectKey: input.subjectKey,
      createdAt: input.now,
      ...values,
    })
    .onConflictDoUpdate({
      target: [
        sessionIssueFindings.projectId,
        sessionIssueFindings.issueKind,
        sessionIssueFindings.subjectKey,
      ],
      set: values,
    })
    .returning({ id: sessionIssueFindings.id });
  if (!row) throw new Error("The session issue finding was not stored.");
  return row.id;
}

/**
 * What this organization's judge calls spent since `since`, reservations included, so they share
 * the one daily budget (a reader on `evalGateSeams.spendSince`, which `register.ts` adds).
 */
export async function judgeSpendSince(
  projectId: string,
  since: Date,
  db: EvalDb = getDb(),
): Promise<number> {
  const [row] = await db
    .select({
      usd: sql<string | number | null>`coalesce(sum(${sessionIssueJudgeCalls.usd}), 0)`,
    })
    .from(sessionIssueJudgeCalls)
    .innerJoin(projects, eq(projects.id, sessionIssueJudgeCalls.projectId))
    .where(
      and(
        sql`${projects.organizationId} = (select ${projects.organizationId} from ${projects} where ${projects.id} = ${projectId})`,
        sql`${sessionIssueJudgeCalls.createdAt} >= ${since.toISOString()}::timestamptz`,
      ),
    );
  return Number(row?.usd ?? 0);
}

/** An issue's finding as the next milestone reads it. */
export interface IssueFinding {
  verdict: "real" | "normal" | "unclear";
  problem: string;
  cause: string | null;
  checkQuestion: string | null;
  fix: { what: string; steps: string[] } | null;
  citations: Array<{ sessionId: string; eventId: string }>;
  tier: "supported" | "hypothesis";
  checkCounts: Record<string, number> | null;
  judgedAt: Date;
  /** Whether its cause and fix may be shown: a real issue whose cause passed the check on the traces. */
  showCause: boolean;
  /** The model read it as the agent's usual way of working: a row to leave out and count with the held-back patterns. */
  normal: boolean;
  /** Who wrote it: the judge's one call, or a Project Agent investigation (`sessionIssueAgent`). */
  source?: "judge" | "agent";
  /** The investigation's thread, for an agent finding. */
  threadId?: string | null;
}

/** Which findings a reader asks for: the judge's (`sessionIssueJudge`), the agent's (`sessionIssueAgent`). */
export interface FindingSources {
  judge: boolean;
  agent: boolean;
}

const JUDGE_ONLY: FindingSources = { judge: true, agent: false };

const sourceAllowed = (row: Pick<SessionIssueFindingRow, "source">, sources: FindingSources) =>
  row.source === "agent" ? sources.agent : sources.judge;

/** The finding of one issue, or null when none is stored. */
export async function readIssueFinding(
  projectId: string,
  issueKind: string,
  subjectKey: string,
  db: EvalDb = getDb(),
  sources: FindingSources = { judge: true, agent: true },
): Promise<IssueFinding | null> {
  const [row] = await db
    .select()
    .from(sessionIssueFindings)
    .where(
      and(
        eq(sessionIssueFindings.projectId, projectId),
        eq(sessionIssueFindings.issueKind, issueKind),
        eq(sessionIssueFindings.subjectKey, subjectKey),
      ),
    )
    .limit(1);
  return row && sourceAllowed(row, sources) ? findingOf(row) : null;
}

/** A stored finding as the page reads it. */
function findingOf(row: SessionIssueFindingRow): IssueFinding {
  const verdict = row.verdict === "real" || row.verdict === "normal" ? row.verdict : "unclear";
  const tier = row.tier === "supported" ? "supported" : "hypothesis";
  return {
    verdict,
    problem: row.problem,
    cause: row.cause,
    checkQuestion: row.checkQuestion,
    fix: row.fix ?? null,
    citations: row.citations,
    tier,
    checkCounts: row.checkCounts ?? null,
    judgedAt: row.judgedAt,
    showCause: verdict === "real" && tier === "supported" && row.cause !== null,
    normal: verdict === "normal",
    source: row.source === "agent" ? "agent" : "judge",
    threadId: row.threadId ?? null,
  };
}

/**
 * The findings of the listed issues (`kind:subject`), in one query, by key. Read only with
 * `sessionIssueJudge` on: the page asks for them then and never otherwise.
 */
export async function readIssueFindings(
  projectId: string,
  keys: readonly string[],
  db: BoundReadDb = getDb(),
  sources: FindingSources = JUDGE_ONLY,
): Promise<Map<string, IssueFinding>> {
  if (keys.length === 0) return new Map();
  const rows = await db
    .select()
    .from(sessionIssueFindings)
    .where(
      and(
        eq(sessionIssueFindings.projectId, projectId),
        inArray(
          sql<string>`${sessionIssueFindings.issueKind} || ':' || ${sessionIssueFindings.subjectKey}`,
          [...new Set(keys)],
        ),
      ),
    );
  return new Map(
    rows
      .filter((row) => sourceAllowed(row, sources))
      .map((row) => [issueKey(row.issueKind, row.subjectKey), findingOf(row)]),
  );
}

/**
 * The questions a model read that are stored as open issues (`reads.ts`), archived ones included
 * (the page splits them), the widest first. Read only with `sessionIssueReads` on.
 */
export async function readModelReadRows(
  projectId: string,
  db: BoundReadDb = getDb(),
): Promise<ReadIssueRow[]> {
  const rows = await db
    .select({
      subjectKey: traceSessionIssues.subjectKey,
      sessions: traceSessionIssues.sessions,
      metrics: traceSessionIssues.metrics,
      exampleSessionIds: traceSessionIssues.exampleSessionIds,
      lastSeenAt: traceSessionIssues.lastSeenAt,
      archivedAt: traceSessionIssues.archivedAt,
    })
    .from(traceSessionIssues)
    .where(
      and(
        eq(traceSessionIssues.projectId, projectId),
        eq(traceSessionIssues.kind, MODEL_READ_KIND),
        eq(traceSessionIssues.status, "open"),
      ),
    )
    .orderBy(desc(traceSessionIssues.sessions), traceSessionIssues.subjectKey);
  return rows.flatMap((row): ReadIssueRow[] => {
    const question = readQuestion(row.subjectKey);
    if (!question) return [];
    const yes = typeof row.metrics.readYes === "number" ? row.metrics.readYes : row.sessions;
    const asked = typeof row.metrics.readAsked === "number" ? row.metrics.readAsked : yes;
    return [
      {
        id: issueKey(MODEL_READ_KIND, row.subjectKey),
        kind: MODEL_READ_KIND,
        subjectKey: row.subjectKey,
        statement: question.statement,
        group: question.group,
        yes,
        asked,
        sessionIds: row.exampleSessionIds,
        lastSeenAt: row.lastSeenAt.toISOString(),
        archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      },
    ];
  });
}

const FOUND_KIND = "agent_found";

/**
 * The issues Ratel's agent found and a count proved (`agent_found`), archived ones included (the
 * page splits them), the widest first, each with its investigation's finding once it passed. Read
 * only with `sessionIssueAgent` on.
 */
export async function readAgentFoundRows(
  projectId: string,
  db: BoundReadDb = getDb(),
): Promise<FoundIssueRow[]> {
  const rows = await db
    .select({ issue: traceSessionIssues, proposal: sessionIssueProposals })
    .from(traceSessionIssues)
    .innerJoin(
      sessionIssueProposals,
      sql`${sessionIssueProposals.id}::text = ${traceSessionIssues.subjectKey}`,
    )
    .where(
      and(
        eq(traceSessionIssues.projectId, projectId),
        eq(traceSessionIssues.kind, FOUND_KIND),
        eq(traceSessionIssues.status, "open"),
      ),
    )
    .orderBy(desc(traceSessionIssues.sessions), traceSessionIssues.subjectKey);
  if (!rows.length) return [];
  const findings = await readIssueFindings(
    projectId,
    rows.map(({ issue }) => issueKey(FOUND_KIND, issue.subjectKey)),
    db,
    { judge: false, agent: true },
  );
  return rows.flatMap(({ issue, proposal }): FoundIssueRow[] => {
    const group = PROBLEM_GROUPS.find((value) => value === proposal.groupName);
    if (!group) return [];
    const yes = typeof issue.metrics.readYes === "number" ? issue.metrics.readYes : issue.sessions;
    const asked = typeof issue.metrics.readAsked === "number" ? issue.metrics.readAsked : yes;
    const finding = findings.get(issueKey(FOUND_KIND, issue.subjectKey));
    return [
      {
        id: issueKey(FOUND_KIND, issue.subjectKey),
        kind: FOUND_KIND,
        subjectKey: issue.subjectKey,
        title: proposal.title,
        problem: proposal.problem,
        group,
        yes,
        asked,
        sessionIds: issue.exampleSessionIds,
        lastSeenAt: issue.lastSeenAt.toISOString(),
        archivedAt: issue.archivedAt ? issue.archivedAt.toISOString() : null,
        finding: finding ? shownFinding(finding) : null,
      },
    ];
  });
}

/** A stored issue whose Project Agent finding passed its check and names a fix (`sessionIssueAgent`). */
export interface AgentFixRow {
  /** The `trace_session_issues` row: the fix archives and comes back through it. */
  rowId: string;
  issueKind: string;
  subjectKey: string;
  /** The agent's title for an issue it found; null for an issue a rule found. */
  issueTitle: string | null;
  toolIds: readonly string[];
  sessions: number;
  calls: number;
  severity: string;
  /** Its finding, with `fix` and `agentThreadId` set. */
  finding: ShownFinding & { fix: NonNullable<ShownFinding["fix"]>; agentThreadId: string };
  /** ISO time its fix was archived; null when it is listed. */
  fixArchivedAt: string | null;
}

/** Agent fixes read at most. */
export const AGENT_FIXES_READ = 50;

/**
 * The open issues whose Project Agent finding passed its check and names a fix, the widest
 * first: those listed on Fixes, or with `archived` those whose fix was archived. Read only with
 * `sessionIssueAgent` on.
 */
export async function readAgentFixes(
  projectId: string,
  db: BoundReadDb = getDb(),
  options: { archived?: boolean } = {},
): Promise<AgentFixRow[]> {
  const rows = await db
    .select({ issue: traceSessionIssues, title: sessionIssueProposals.title })
    .from(traceSessionIssues)
    .innerJoin(
      sessionIssueFindings,
      and(
        eq(sessionIssueFindings.projectId, traceSessionIssues.projectId),
        eq(sessionIssueFindings.issueKind, traceSessionIssues.kind),
        eq(sessionIssueFindings.subjectKey, traceSessionIssues.subjectKey),
        eq(sessionIssueFindings.source, "agent"),
        eq(sessionIssueFindings.verdict, "real"),
      ),
    )
    .leftJoin(
      sessionIssueProposals,
      and(
        eq(traceSessionIssues.kind, "agent_found"),
        sql`${sessionIssueProposals.id}::text = ${traceSessionIssues.subjectKey}`,
      ),
    )
    .where(
      and(
        eq(traceSessionIssues.projectId, projectId),
        eq(traceSessionIssues.status, "open"),
        isNull(traceSessionIssues.archivedAt),
        options.archived
          ? isNotNull(traceSessionIssues.fixArchivedAt)
          : isNull(traceSessionIssues.fixArchivedAt),
      ),
    )
    .orderBy(desc(traceSessionIssues.sessions), traceSessionIssues.id)
    .limit(AGENT_FIXES_READ);
  if (!rows.length) return [];
  const findings = await readIssueFindings(
    projectId,
    rows.map(({ issue }) => issueKey(issue.kind, issue.subjectKey)),
    db,
    { judge: false, agent: true },
  );
  return rows.flatMap(({ issue, title }): AgentFixRow[] => {
    const stored = findings.get(issueKey(issue.kind, issue.subjectKey));
    const shown = stored ? shownFinding(stored) : null;
    if (!shown?.fix || !shown.agentThreadId) return [];
    return [
      {
        rowId: issue.id,
        issueKind: issue.kind,
        subjectKey: issue.subjectKey,
        issueTitle: title ?? null,
        toolIds: issue.toolIds,
        sessions: issue.sessions,
        calls: issue.calls,
        severity: issue.severity,
        finding: { ...shown, fix: shown.fix, agentThreadId: shown.agentThreadId },
        fixArchivedAt: issue.fixArchivedAt ? issue.fixArchivedAt.toISOString() : null,
      },
    ];
  });
}
