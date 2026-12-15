import { and, eq, sql } from "drizzle-orm";
import {
  type BoundReadDb,
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import {
  type ProblemWindow,
  readSessionProblemEvents,
  readToolMedians,
  SESSION_EVENT_ROW_LIMIT,
} from "@/lib/readings/session-issues/queries";
import { traceSessionIssues } from "@/lib/readings/session-issues/schema";
import {
  findSessionIssue,
  parseProblemId,
  type SessionIssue,
} from "@/lib/readings/trace-problems/session-issue";
import type { ProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import { buildTimelines } from "@/lib/readings/trace-problems/timeline";
import type { ProblemKind } from "@/lib/readings/trace-problems/types";
import { readSessionStory, type StoryStep } from "./session-story";

/**
 * A session opened from an issue (`?issue=<id>` on the session page): that
 * one session's events read again and the same rules run over them, to say
 * which of its calls the issue is made of. Nothing is written. An issue read
 * across sessions that one session can't show is checked against the stored
 * issue's examples instead, and the session is then shown whole. The session
 * page wraps the read in `loadOrFallback`: a failed read marks nothing and
 * says so, and the session still shows.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export type SessionIssueMarks =
  /** The issue is in the session: `eventIds` are the events of its calls; `steps` the session told in order, the issue's marked. */
  | ({ state: "found"; steps: readonly StoryStep[] } & SessionIssue)
  /**
   * Read across sessions, so one session can't say which of its calls belong to it, but the
   * stored issue lists this session among its examples: `steps` are the session whole, none marked.
   */
  | { state: "example"; id: string; kind: ProblemKind; steps: readonly StoryStep[] }
  /** None of the session's events belong to it, or the id names no kind of issue (`kind` is then null). */
  | { state: "not_found"; id: string; kind: ProblemKind | null }
  /** The session's events could not be read. */
  | { state: "unavailable"; id: string; kind: ProblemKind | null };

/** What the page falls back to when the read failed. */
export function unavailableSessionIssue(id: string): SessionIssueMarks {
  return { state: "unavailable", id, kind: parseProblemId(id)?.kind ?? null };
}

/** Hours either side of when an issue happened that a session without turns is read over. */
const ISSUE_TIME_SPAN_MS = 12 * HOUR_MS;

/**
 * Where to read a session from when it has no closed turn (its agent sends no
 * turn ids and no reading placed it yet): around the time the issue happened,
 * which the issue's link carries (`?at=`).
 */
export function issueTimeWindow(at: number): ProblemWindow {
  return { from: new Date(at - ISSUE_TIME_SPAN_MS), to: new Date(at + ISSUE_TIME_SPAN_MS) };
}

export interface SessionIssueRequest {
  projectId: string;
  sessionId: string;
  /** `<kind>:<subject>`, as the Session issues page names an issue. */
  issueId: string;
  /** When the session ran ({@link sessionEventWindow}). */
  window: ProblemWindow;
  /** The window the issue was read over on the Session issues page: what a tool's usual duration is measured in. */
  days: number;
  now?: Date;
  thresholds?: ProblemThresholds;
  /** The most rows the session's read takes. */
  rowLimit?: number;
}

/** The issue's events in the session, against any database a bounded read runs on. */
export async function readSessionIssue(
  db: BoundReadDb,
  request: SessionIssueRequest,
): Promise<SessionIssueMarks> {
  const { projectId, sessionId, issueId, thresholds } = request;
  const parsed = parseProblemId(issueId);
  if (!parsed) return { state: "not_found", id: issueId, kind: null };
  const { rows } = await readSessionProblemEvents(
    db,
    projectId,
    sessionId,
    request.window,
    request.rowLimit ?? SESSION_EVENT_ROW_LIMIT,
  );
  const timeline = buildTimelines(rows)[0];
  if (!timeline) return { state: "not_found", id: issueId, kind: parsed.kind };
  // Only the slow-call rule looks past the session: what its tool usually takes, over the window the issue was read in.
  let medians: ReadonlyMap<string, number> | undefined;
  if (parsed.kind === "slow_call") {
    const to = request.now ?? new Date();
    medians = await readToolMedians(
      db,
      projectId,
      [parsed.subjectKey],
      { from: new Date(to.getTime() - request.days * DAY_MS), to },
      thresholds,
    );
  }
  const issue = findSessionIssue(timeline, issueId, {
    ...(medians ? { medians } : {}),
    ...(thresholds ? { thresholds } : {}),
  });
  if (!issue) {
    // An issue read across sessions (a time limit, a change over the window): the session is
    // still one of its examples when the stored issue says so, and is shown whole.
    const example = await isStoredExample(db, projectId, parsed, sessionId);
    if (!example) return { state: "not_found", id: issueId, kind: parsed.kind };
    const steps = await readSessionStory(
      db,
      projectId,
      sessionId,
      request.window,
      timeline,
      new Set(),
    );
    return { state: "example", id: issueId, kind: parsed.kind, steps };
  }
  const steps = await readSessionStory(
    db,
    projectId,
    sessionId,
    request.window,
    timeline,
    new Set(issue.eventIds),
  );
  return { state: "found", ...issue, steps };
}

/** Whether the stored issue lists this session among its examples. */
async function isStoredExample(
  db: BoundReadDb,
  projectId: string,
  issue: { kind: ProblemKind; subjectKey: string },
  sessionId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: traceSessionIssues.id })
    .from(traceSessionIssues)
    .where(
      and(
        eq(traceSessionIssues.projectId, projectId),
        eq(traceSessionIssues.kind, issue.kind),
        eq(traceSessionIssues.subjectKey, issue.subjectKey),
        sql`${sessionId} = any(${traceSessionIssues.exampleSessionIds})`,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** The read under the supplementary timeout; throws on failure (the page falls back to {@link unavailableSessionIssue}). */
export function loadSessionIssue(
  request: SessionIssueRequest,
  db?: BoundReadDb,
): Promise<SessionIssueMarks> {
  return withStatementTimeout((tx) => readSessionIssue(tx, request), {
    operation: "session_issue_marks",
    timeoutMs: supplementaryReadTimeoutMs(),
    ...(db ? { db } : {}),
  });
}
