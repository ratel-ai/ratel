import {
  type BoundReadDb,
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import type { WindowDays } from "@/lib/readings/trace-signals/view";
import { readProblemsPage } from "./page-load";
import type { IssueRow, ProblemsFocus, ProblemsPageModel } from "./page-model";
import { DEFAULT_PROBLEMS_QUERY, problemsHref } from "./paths";

/**
 * Session issues on the Agent health Summary: only the few issues behind most
 * of the waste (the Pareto), what fixing them saves, and the way to the
 * Session issues page, where every issue is listed. Read with that page's own
 * read, so the figures are the page's, under the shorter timeout of a read the
 * Summary can do without. The Summary wraps it in `loadOrFallback`: a failed
 * read hides the block.
 */

export interface SessionIssuesSummaryModel {
  projectId: string;
  windowDays: WindowDays;
  /** Epoch ms of the read. */
  readAt: number;
  /** The Session issues page on the same window. */
  href: string;
  sessions: number;
  sessionsWithIssues: number;
  /** Every issue the window holds; the page lists them all. */
  issueCount: number;
  /** The Pareto; null when nothing went to waste. */
  focus: ProblemsFocus | null;
  /** The issue of each of the few causes, in the Pareto's order: the same rows the page lists first. */
  top: readonly IssueRow[];
  /** Tokens come from model calls, not from arguments. */
  tokensMeasured: boolean;
}

/** The Summary's block of a reading of the issues list (ordered by share of waste, the page's default). */
export function sessionIssuesSummary(
  page: ProblemsPageModel,
  readAt: number,
): SessionIssuesSummaryModel {
  const { days } = page.query;
  const rows = page.list.view === "issues" ? page.list.rows : [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const top = (page.focus?.causes ?? []).flatMap((cause) => byId.get(cause.problemId) ?? []);
  return {
    projectId: page.projectId,
    windowDays: days,
    readAt,
    href: problemsHref(page.projectId, { days }),
    sessions: page.totals.sessions,
    sessionsWithIssues: page.totals.sessionsWithProblems,
    issueCount: page.counts.issues,
    focus: page.focus,
    top,
    tokensMeasured: page.sent.tokensMeasured,
  };
}

export interface SessionIssuesSummaryRequest {
  projectId: string;
  windowDays: WindowDays;
  now?: Date;
  /** The most rows the read takes; the page's own limit when left out. */
  rowLimit?: number;
  /** As the page reads it (`sessionIssueWaits`). */
  skipWaits?: boolean;
  /** As the page reads it (`sessionIssueCoverage`). */
  coverage?: boolean;
}

/** The block's read under the supplementary timeout; throws on failure (the Summary hides the block). */
export function loadSessionIssuesSummary(
  request: SessionIssuesSummaryRequest,
  db?: BoundReadDb,
): Promise<SessionIssuesSummaryModel> {
  const now = request.now ?? new Date();
  return withStatementTimeout(
    async (tx) => {
      const page = await readProblemsPage(tx, {
        projectId: request.projectId,
        query: { ...DEFAULT_PROBLEMS_QUERY, days: request.windowDays },
        now,
        ...(request.rowLimit === undefined ? {} : { rowLimit: request.rowLimit }),
        ...(request.skipWaits ? { skipWaits: true } : {}),
        ...(request.coverage ? { coverage: true } : {}),
      });
      return sessionIssuesSummary(page, now.getTime());
    },
    {
      operation: "session_issues_summary_row",
      timeoutMs: supplementaryReadTimeoutMs(),
      ...(db ? { db } : {}),
    },
  );
}
