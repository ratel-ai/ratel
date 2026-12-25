import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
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
 * run): the open ones for Fixes, and what a person sets from a fix (dismissed
 * archives the fix, `fix_archived_at`; made is `fixed`) or from an issue
 * (archived, `archived_at`), which later runs keep.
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
    ...(row.exampleSessionIds.length > 0 ? { exampleSessionIds: row.exampleSessionIds } : {}),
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
    .where(
      and(
        eq(traceSessionIssues.projectId, projectId),
        eq(traceSessionIssues.status, "open"),
        isNull(traceSessionIssues.archivedAt),
        isNull(traceSessionIssues.fixArchivedAt),
      ),
    )
    .orderBy(
      desc(traceSessionIssues.sessions),
      desc(traceSessionIssues.calls),
      traceSessionIssues.id,
    )
    .limit(limit);
  return rows.flatMap((row) => sessionIssueInput(row) ?? []);
}

/**
 * Set an open session issue to what a person decided on its fix: dismissed
 * (`muted`, written as its fix archived: `fix_archived_at`, the status stays
 * open) or `fixed` (the change was made). Only an open row whose fix is not
 * archived changes, so the second click of two is a no-op; false when nothing changed.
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
  // A run cut by the row limit read fewer days than its window (`coveredDays`, as Fixes reads it): its counts are of those days.
  const covered = sql`coalesce(nullif((${traceSessionIssues.metrics}->>'coveredDays')::numeric, 0), ${traceSessionIssues.windowDays})`;
  const applied =
    status === "fixed"
      ? {
          fixedAt: now,
          fixBaseline: sql`jsonb_build_object('times', ${traceSessionIssues.occurrences}, 'calls', ${traceSessionIssues.calls}, 'sessions', ${traceSessionIssues.sessions}, 'windowDays', least(${traceSessionIssues.windowDays}, ${covered}, greatest(1, ceil(extract(epoch from (${now.toISOString()}::timestamptz - ${traceSessionIssues.firstSeenAt})) / 86400))))`,
          fixAfter: null,
        }
      : {};
  const rows = await db
    .update(traceSessionIssues)
    .set(
      status === "fixed"
        ? { status, updatedAt: now, ...applied }
        : { fixArchivedAt: now, updatedAt: now },
    )
    .where(
      and(
        eq(traceSessionIssues.projectId, projectId),
        eq(traceSessionIssues.id, id),
        eq(traceSessionIssues.status, "open"),
        isNull(traceSessionIssues.fixArchivedAt),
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
 * fix can gather several): dismissed archives the fix, applied is `fixed`. Returns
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

type WriteDb = Pick<ReturnType<typeof getDb>, "update">;

/**
 * Archive stored session issues, or put them back (`archived_at`, `archived_by`): an archived
 * issue leaves the list and Fixes, is kept, and no signal run reopens, changes its mark or
 * deletes it. Its status, its fix's state and its figures are left as they were, so put back
 * returns it to where it stood. Returns the ids that changed.
 */
export async function setSessionIssuesArchived(
  projectId: string,
  ids: readonly string[],
  archived: boolean,
  by: string,
  now: Date,
  db: WriteDb = getDb(),
): Promise<string[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const rows = await db
    .update(traceSessionIssues)
    .set(
      archived
        ? { archivedAt: now, archivedBy: by, updatedAt: now }
        : { archivedAt: null, archivedBy: null, updatedAt: now },
    )
    .where(
      and(
        eq(traceSessionIssues.projectId, projectId),
        inArray(traceSessionIssues.id, unique),
        archived ? isNull(traceSessionIssues.archivedAt) : isNotNull(traceSessionIssues.archivedAt),
      ),
    )
    .returning({ id: traceSessionIssues.id });
  return rows.map((row) => row.id);
}

/** Subject keys longer than this are refused: the page's keys are tool ids and fingerprints. */
export const MAX_SUBJECT_KEY = 1_000;

/**
 * Archive a session issue by its kind and subject, or put it back. The page recomputes its issues
 * and stores nothing, so an issue it lists may have no stored row yet: archiving then stores a
 * placeholder row first (no figures, `window_days` 0, no run), which a later signal run fills in
 * and keeps archived. Put back clears the marks, and removes a placeholder no run has filled.
 * Returns whether anything changed.
 */
export async function setSessionIssueArchivedBySubject(
  projectId: string,
  issue: { kind: string; subjectKey: string },
  archived: boolean,
  by: string,
  now: Date,
  db: Pick<ReturnType<typeof getDb>, "insert" | "update" | "delete"> = getDb(),
): Promise<boolean> {
  const where = and(
    eq(traceSessionIssues.projectId, projectId),
    eq(traceSessionIssues.kind, issue.kind),
    eq(traceSessionIssues.subjectKey, issue.subjectKey),
  );
  if (archived) {
    const rows = await db
      .insert(traceSessionIssues)
      .values({
        projectId,
        kind: issue.kind,
        subjectKey: issue.subjectKey,
        severity: "low",
        occurrences: 0,
        calls: 0,
        sessions: 0,
        toolMs: 0,
        argsBytes: 0,
        windowDays: 0,
        firstSeenAt: now,
        lastSeenAt: now,
        archivedAt: now,
        archivedBy: by,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          traceSessionIssues.projectId,
          traceSessionIssues.kind,
          traceSessionIssues.subjectKey,
        ],
        set: { archivedAt: now, archivedBy: by, updatedAt: now },
        setWhere: isNull(traceSessionIssues.archivedAt),
      })
      .returning({ id: traceSessionIssues.id });
    return rows.length > 0;
  }
  const rows = await db
    .update(traceSessionIssues)
    .set({ archivedAt: null, archivedBy: null, updatedAt: now })
    .where(and(where, isNotNull(traceSessionIssues.archivedAt)))
    .returning({ id: traceSessionIssues.id });
  if (rows.length === 0) return false;
  // A placeholder only archiving wrote: nothing to keep once it is put back.
  await db
    .delete(traceSessionIssues)
    .where(
      and(
        where,
        isNull(traceSessionIssues.lastRunId),
        eq(traceSessionIssues.windowDays, 0),
        isNull(traceSessionIssues.archivedAt),
      ),
    );
  return true;
}

/** The archived session issues' ids as the page knows them (`kind:subject`), with when each was archived. */
export async function readArchivedIssueKeys(
  projectId: string,
  db: Pick<BoundReadDb, "select"> = getDb(),
): Promise<Map<string, string>> {
  const rows = await db
    .select({
      kind: traceSessionIssues.kind,
      subjectKey: traceSessionIssues.subjectKey,
      archivedAt: traceSessionIssues.archivedAt,
    })
    .from(traceSessionIssues)
    .where(
      and(eq(traceSessionIssues.projectId, projectId), isNotNull(traceSessionIssues.archivedAt)),
    );
  return new Map(
    rows.map((row) => [`${row.kind}:${row.subjectKey}`, (row.archivedAt as Date).toISOString()]),
  );
}

/**
 * Put back a session issue's archived (dismissed) fix: `fix_archived_at` cleared on every stored
 * issue the fix stands for, so it shows on Fixes again. Returns how many rows changed.
 */
export async function restoreSessionIssueFixes(
  projectId: string,
  ids: readonly string[],
  now: Date,
  db: WriteDb = getDb(),
): Promise<number> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return 0;
  const rows = await db
    .update(traceSessionIssues)
    .set({ fixArchivedAt: null, updatedAt: now })
    .where(
      and(
        eq(traceSessionIssues.projectId, projectId),
        inArray(traceSessionIssues.id, unique),
        isNotNull(traceSessionIssues.fixArchivedAt),
      ),
    )
    .returning({ id: traceSessionIssues.id });
  return rows.length;
}

/** Archived rows read at most, the newest first. */
export const ARCHIVED_SESSION_ISSUES_READ = 200;

/** A stored issue archived by a person, or whose fix was archived. */
export interface ArchivedSessionIssue {
  issue: SessionIssueInput;
  /** Epoch ms when the issue was archived; null when only its fix is. */
  archivedAt: number | null;
  /** Epoch ms when its fix was archived; null when it was not. */
  fixArchivedAt: number | null;
}

/** A project's archived session issues and archived session fixes, the newest first. */
export async function listArchivedSessionIssues(
  projectId: string,
  db: BoundReadDb = getDb(),
  limit: number = ARCHIVED_SESSION_ISSUES_READ,
): Promise<ArchivedSessionIssue[]> {
  const rows = await db
    .select()
    .from(traceSessionIssues)
    .where(
      and(
        eq(traceSessionIssues.projectId, projectId),
        or(isNotNull(traceSessionIssues.archivedAt), isNotNull(traceSessionIssues.fixArchivedAt)),
      ),
    )
    .orderBy(
      desc(sql`greatest(${traceSessionIssues.archivedAt}, ${traceSessionIssues.fixArchivedAt})`),
      traceSessionIssues.id,
    )
    .limit(limit);
  return rows.flatMap((row) => {
    const issue = sessionIssueInput(row);
    return issue
      ? [
          {
            issue,
            archivedAt: row.archivedAt?.getTime() ?? null,
            fixArchivedAt: row.fixArchivedAt?.getTime() ?? null,
          },
        ]
      : [];
  });
}
