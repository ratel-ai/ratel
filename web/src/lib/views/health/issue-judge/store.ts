import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import { projects } from "@/lib/platform/projects/schema";
import { traceSessionIssues } from "@/lib/readings/session-issues/schema";
import type { EvalDb } from "@/lib/views/eval-gate/runs";
import { lockOrganizationSpend, organizationModelSpendSince } from "@/lib/views/eval-gate/store";
import { sessionIssueInput } from "@/lib/views/health/session-issues/stored";
import { factsHash, issueKey, type JudgeAnswer, type JudgeCandidate } from "./judge";
import { MODEL_READ_KIND, type ReadIssueRow, readQuestion } from "./read-questions";
import {
  type SessionIssueFindingRow,
  sessionIssueFindings,
  sessionIssueJudgeCalls,
} from "./schema";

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
}

/** The finding of one issue, or null when none is stored. */
export async function readIssueFinding(
  projectId: string,
  issueKind: string,
  subjectKey: string,
  db: EvalDb = getDb(),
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
  return row ? findingOf(row) : null;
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
  return new Map(rows.map((row) => [issueKey(row.issueKind, row.subjectKey), findingOf(row)]));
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
