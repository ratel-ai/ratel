import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import {
  type TraceSessionIssueRow,
  traceSessionIssues,
} from "@/lib/readings/session-issues/schema";
import { issueEvidence } from "@/lib/readings/trace-problems/evidence";
import { parseErrorHint } from "@/lib/readings/trace-problems/hints";
import {
  type ErrorClass,
  PROBLEM_KINDS,
  type ProblemKind,
  type ProblemSeverity,
} from "@/lib/readings/trace-problems/types";
import {
  type FixAfter,
  type FixBaseline,
  parseFixAfter,
  parseFixBaseline,
  parseStoredWaste,
} from "@/lib/views/fixes/session-effect";
import { type SessionIssueInput, sessionIssueProblem } from "@/lib/views/fixes/session-issues";

/**
 * The stored session issues (`trace_session_issues`, written by the signal
 * run): the open ones for Fixes, and the two statuses a person sets from a
 * fix (dismissed is `muted`, made is `fixed`), which later runs keep.
 */

/** Open rows read at most, the widest first. */
export const SESSION_ISSUES_READ = 200;

const SEVERITIES: readonly ProblemSeverity[] = ["high", "medium", "low"];
const ERROR_CLASSES: readonly ErrorClass[] = [
  "validation",
  "not_found",
  "permission",
  "rate_limit",
  "timeout",
  "server",
  "limit",
  "tool_unavailable",
  "not_connected",
  "wrong_tool",
  "other",
];

/** A stored row as a fix reads it; null for a kind or severity this build does not know. */
export function sessionIssueInput(row: TraceSessionIssueRow): SessionIssueInput | null {
  const kind = PROBLEM_KINDS.find((value): value is ProblemKind => value === row.kind);
  const severity = SEVERITIES.find((value) => value === row.severity);
  if (!kind || !severity) return null;
  const errorClass = ERROR_CLASSES.find((value) => value === row.errorClass);
  const hint = parseErrorHint(row.hint);
  const waste = parseStoredWaste(row.waste);
  return {
    id: row.id,
    kind,
    subjectKey: row.subjectKey,
    toolIds: row.toolIds,
    severity,
    occurrences: row.occurrences,
    calls: row.calls,
    sessions: row.sessions,
    toolMs: row.toolMs,
    argsBytes: row.argsBytes,
    costUsd: row.costUsd === null ? null : Number(row.costUsd),
    metrics: row.metrics,
    ...(row.errorKey !== null && errorClass
      ? {
          error: {
            key: row.errorKey,
            template: row.errorTemplate ?? "",
            errorClass,
            noDetail: row.errorNoDetail === true,
            ...(hint?.tool ? { suggestedTool: hint.tool } : {}),
          },
        }
      : {}),
    ...(hint ? { hint } : {}),
    ...(waste ? { waste } : {}),
    windowDays: row.windowDays,
    firstSeenAt: row.firstSeenAt.getTime(),
    lastSeenAt: row.lastSeenAt.getTime(),
  };
}

/** A project's open session issues, the ones seen in the most sessions first. */
export async function listOpenSessionIssues(
  projectId: string,
  db: BoundReadDb = getDb(),
  limit: number = SESSION_ISSUES_READ,
): Promise<SessionIssueInput[]> {
  const rows = await db
    .select()
    .from(traceSessionIssues)
    .where(and(eq(traceSessionIssues.projectId, projectId), eq(traceSessionIssues.status, "open")))
    .orderBy(
      desc(traceSessionIssues.sessions),
      desc(traceSessionIssues.calls),
      traceSessionIssues.id,
    )
    .limit(limit);
  return rows.flatMap((row) => sessionIssueInput(row) ?? []);
}

/**
 * Set an open session issue to what a person decided on its fix: `muted`
 * (dismissed) or `fixed` (the change was made). Only an open row changes, so
 * the second click of two is a no-op; false when nothing changed.
 */
export async function setSessionIssueStatus(
  projectId: string,
  id: string,
  status: "muted" | "fixed",
  now: Date,
  db: Pick<ReturnType<typeof getDb>, "update"> = getDb(),
): Promise<boolean> {
  // Marked applied: when, and how often it happened up to then, so later runs can say before and since.
  // The days are those since it was first seen, within the window: a rate over days with no sessions yet would read too low.
  const applied =
    status === "fixed"
      ? {
          fixedAt: now,
          fixBaseline: sql`jsonb_build_object('times', ${traceSessionIssues.occurrences}, 'calls', ${traceSessionIssues.calls}, 'sessions', ${traceSessionIssues.sessions}, 'windowDays', least(${traceSessionIssues.windowDays}, greatest(1, ceil(extract(epoch from (${now.toISOString()}::timestamptz - ${traceSessionIssues.firstSeenAt})) / 86400))))`,
          fixAfter: null,
        }
      : {};
  const rows = await db
    .update(traceSessionIssues)
    .set({ status, updatedAt: now, ...applied })
    .where(
      and(
        eq(traceSessionIssues.projectId, projectId),
        eq(traceSessionIssues.id, id),
        eq(traceSessionIssues.status, "open"),
      ),
    )
    .returning();
  const row = rows[0];
  if (!row) return false;
  // The fix's own number goes with the baseline (what it is, where it should come to, how to read it again), so
  // later readings measure that number, whatever the issue's figures become. Only a target that can be read again is kept.
  const issue = status === "fixed" ? sessionIssueInput(row) : null;
  const target = issue ? issueEvidence(sessionIssueProblem(issue))?.target : undefined;
  if (target?.spec) {
    const kept = {
      measure: target.measure,
      now: target.now,
      goal: target.goal,
      unit: target.unit,
      spec: target.spec,
    };
    await db
      .update(traceSessionIssues)
      .set({
        fixBaseline: sql`${traceSessionIssues.fixBaseline} || ${JSON.stringify({ target: kept })}::jsonb`,
      })
      .where(and(eq(traceSessionIssues.projectId, projectId), eq(traceSessionIssues.id, id)));
  }
  return true;
}

/** Applied fixes read at most, the newest first. */
export const APPLIED_SESSION_ISSUES_READ = 50;

/** A stored issue whose fix a person marked applied, with what was counted before and since. */
export interface AppliedSessionIssue {
  issue: SessionIssueInput;
  /** Epoch ms. */
  fixedAt: number;
  baseline: FixBaseline | null;
  after: FixAfter | null;
}

/** A project's session issues whose fix was marked applied, the newest first. Rows marked before the moment was kept are left out: there is nothing to measure them against. */
export async function listAppliedSessionIssues(
  projectId: string,
  db: BoundReadDb = getDb(),
  limit: number = APPLIED_SESSION_ISSUES_READ,
): Promise<AppliedSessionIssue[]> {
  const rows = await db
    .select()
    .from(traceSessionIssues)
    .where(
      and(
        eq(traceSessionIssues.projectId, projectId),
        eq(traceSessionIssues.status, "fixed"),
        isNotNull(traceSessionIssues.fixedAt),
      ),
    )
    .orderBy(desc(traceSessionIssues.fixedAt), traceSessionIssues.id)
    .limit(limit);
  return rows.flatMap((row) => {
    const issue = sessionIssueInput(row);
    return issue && row.fixedAt
      ? [
          {
            issue,
            fixedAt: row.fixedAt.getTime(),
            baseline: parseFixBaseline(row.fixBaseline),
            after: parseFixAfter(row.fixAfter),
          },
        ]
      : [];
  });
}

/**
 * Put applied fixes back among the open ones: the change was not made after
 * all, or did not hold. The issue is open again and its measurement is
 * dropped. Returns how many rows changed.
 */
export async function reopenSessionIssues(
  projectId: string,
  ids: readonly string[],
  now: Date,
  db: Pick<ReturnType<typeof getDb>, "update"> = getDb(),
): Promise<number> {
  let changed = 0;
  for (const id of new Set(ids)) {
    const rows = await db
      .update(traceSessionIssues)
      .set({
        status: "open",
        fixedAt: null,
        fixBaseline: null,
        fixAfter: null,
        missedRuns: 0,
        resolvedAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(traceSessionIssues.projectId, projectId),
          eq(traceSessionIssues.id, id),
          eq(traceSessionIssues.status, "fixed"),
        ),
      )
      .returning({ id: traceSessionIssues.id });
    changed += rows.length;
  }
  return changed;
}

/** What a person decided on a session issue's fix. */
export type SessionFixDecision = "dismissed" | "applied";

/**
 * A decision on a fix, written to every stored issue the fix stands for (one
 * fix can gather several): dismissed is `muted`, applied is `fixed`. Returns
 * how many rows changed; none means the fix was already decided or resolved.
 */
export async function decideSessionIssues(
  projectId: string,
  ids: readonly string[],
  decision: SessionFixDecision,
  now: Date,
  db: Pick<ReturnType<typeof getDb>, "update"> = getDb(),
): Promise<number> {
  let changed = 0;
  for (const id of new Set(ids)) {
    if (
      await setSessionIssueStatus(
        projectId,
        id,
        decision === "applied" ? "fixed" : "muted",
        now,
        db,
      )
    )
      changed += 1;
  }
  return changed;
}
