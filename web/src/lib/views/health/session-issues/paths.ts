import type { ProblemGroup } from "@/lib/readings/trace-problems/groups";
import type { ProblemKind } from "@/lib/readings/trace-problems/types";
import { DEFAULT_WINDOW_DAYS, type WindowDays } from "@/lib/readings/trace-signals/view";

/**
 * The session issues' query, which Agent health's issue list reads: the list,
 * its order, the group (or the kind, for links made before groups) the issues
 * are narrowed to and the window. Also the link to one session told around an
 * issue, and the parsers of its parameters.
 */

/**
 * The one list, of issues by the group of the fix they lead to. A Sessions list
 * and an Errors list came first and were taken out: a link to either opens the
 * issues (every error is an issue in Errors, Outages or Tool related).
 */
export const PROBLEM_VIEWS = ["issues"] as const;
export type ProblemView = (typeof PROBLEM_VIEWS)[number];
export const DEFAULT_PROBLEM_VIEW: ProblemView = "issues";

/** What each list can be ordered by, as the URL names it; the first is the list's default. */
export const PROBLEM_SORTS = {
  issues: ["share", "sessions", "times"],
} as const;

export type ProblemSort<V extends ProblemView = ProblemView> = (typeof PROBLEM_SORTS)[V][number];
/** The same shape as the table's (`components/ds/table-model`). */
export type ProblemSortDirection = "asc" | "desc";
export const DEFAULT_PROBLEM_DIRECTION: ProblemSortDirection = "desc";

export interface ProblemsQuery {
  view: ProblemView;
  /** One of the open list's sorts. */
  sort: ProblemSort;
  dir: ProblemSortDirection;
  /** Narrows the issues list to the issues of one fix (`groups.ts`); null on the other lists. */
  group: ProblemGroup | null;
  /** Narrows the issues list to one kind; kept so links made before groups still open. Null on the other lists. */
  kind: ProblemKind | null;
  days: WindowDays;
}

export const defaultProblemSort = <V extends ProblemView>(view: V): ProblemSort<V> =>
  PROBLEM_SORTS[view][0];

export const DEFAULT_PROBLEMS_QUERY: ProblemsQuery = {
  view: DEFAULT_PROBLEM_VIEW,
  sort: defaultProblemSort(DEFAULT_PROBLEM_VIEW),
  dir: DEFAULT_PROBLEM_DIRECTION,
  group: null,
  kind: null,
  days: DEFAULT_WINDOW_DAYS,
};

/**
 * One session told around an issue (its own page): the issue it
 * was opened from, the window it was read over when that is not the default
 * week, and when it happened in the session, which is where its events are read.
 */
export function issueSessionHref(
  projectId: string,
  sessionId: string,
  opts: { issue: string; days?: number | null; at?: number | null },
): string {
  const params = new URLSearchParams({ issue: opts.issue });
  if (opts.days && opts.days !== DEFAULT_WINDOW_DAYS) params.set("days", String(opts.days));
  if (opts.at) params.set("at", String(Math.round(opts.at)));
  return `/project/${encodeURIComponent(projectId)}/health/session-issues/sessions/${encodeURIComponent(sessionId)}?${params.toString()}`;
}

/** The issue a session page was opened from, from `?issue=<kind>:<subject>`; null when there is none. */
export function parseIssueParam(value: string | readonly string[] | undefined): string | null {
  const first = (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
  return first.length > 0 && first.length <= 400 ? first : null;
}

/** When the issue happened in the session, from `?at=<epoch ms>`; null when it is not a plausible time. */
export function parseIssueTime(value: string | readonly string[] | undefined): number | null {
  const first = (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
  return /^\d{12,14}$/.test(first) ? Number(first) : null;
}
