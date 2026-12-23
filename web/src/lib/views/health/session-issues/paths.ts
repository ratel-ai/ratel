import { PROBLEM_GROUPS, type ProblemGroup } from "@/lib/readings/trace-problems/groups";
import { PROBLEM_KINDS, type ProblemKind } from "@/lib/readings/trace-problems/types";
import {
  agentHealthHref,
  DEFAULT_WINDOW_DAYS,
  parseWindowDays,
  type WindowDays,
} from "@/lib/readings/trace-signals/view";

/**
 * Session issues' URL: which list is open, how it is ordered, the group (or
 * the kind, for links made before groups) the issues are narrowed to and the
 * window. Every default leaves the URL bare,
 * and every link to the page is built here.
 */

/** Group keys from before a group was renamed or split, so old links still open something sensible. */
const GROUP_ALIASES: Readonly<Record<string, ProblemGroup>> = {
  tool_choice: "tools",
  loops: "repeated_work",
};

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

type Search = Readonly<Record<string, string | readonly string[] | undefined>>;

const first = (value: string | readonly string[] | undefined): string | null => {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string" ? raw.trim() : null;
};

/** What a page URL asks for; anything it does not know reads as the default. */
export function parseProblemsQuery(search: Search, maxDays: number): ProblemsQuery {
  const view = PROBLEM_VIEWS.find((value) => value === first(search.view)) ?? DEFAULT_PROBLEM_VIEW;
  const sorts: readonly ProblemSort[] = PROBLEM_SORTS[view];
  return {
    view,
    // A sort of a column the list no longer has (severity, tokens, last seen...) reads as the default.
    sort: sorts.find((value) => value === first(search.sort)) ?? defaultProblemSort(view),
    dir: first(search.dir) === "asc" ? "asc" : DEFAULT_PROBLEM_DIRECTION,
    group:
      view === "issues"
        ? (PROBLEM_GROUPS.find(
            (value) => value === (GROUP_ALIASES[first(search.group) ?? ""] ?? first(search.group)),
          ) ?? null)
        : null,
    kind:
      view === "issues"
        ? (PROBLEM_KINDS.find((value) => value === first(search.kind)) ?? null)
        : null,
    days: parseWindowDays(search.days, maxDays),
  };
}

/**
 * The page on a list, an order, a group or kind and a window. A sort the list does not
 * have is dropped, so a link that changes the list starts from its default order.
 */
export function problemsHref(projectId: string, query: Partial<ProblemsQuery> = {}): string {
  const view = query.view ?? DEFAULT_PROBLEM_VIEW;
  const sorts: readonly ProblemSort[] = PROBLEM_SORTS[view];
  const sort = query.sort && sorts.includes(query.sort) ? query.sort : defaultProblemSort(view);
  const params = new URLSearchParams();
  if (view !== DEFAULT_PROBLEM_VIEW) params.set("view", view);
  if (view === "issues" && query.group) params.set("group", query.group);
  if (view === "issues" && query.kind) params.set("kind", query.kind);
  if (sort !== defaultProblemSort(view)) params.set("sort", sort);
  if (query.dir && query.dir !== DEFAULT_PROBLEM_DIRECTION) params.set("dir", query.dir);
  if (query.days && query.days !== DEFAULT_WINDOW_DAYS) params.set("days", String(query.days));
  const text = params.toString();
  const path = `/project/${encodeURIComponent(projectId)}/health/session-issues`;
  return text ? `${path}?${text}` : path;
}

/** The page with one row's Panel open: `peek` is the row's id (an issue's, or an error's on the Errors list). */
export function problemPeekHref(
  projectId: string,
  query: Partial<ProblemsQuery>,
  peek: string,
): string {
  const href = problemsHref(projectId, query);
  return `${href}${href.includes("?") ? "&" : "?"}peek=${encodeURIComponent(peek)}`;
}

/** Agent health on a window with one issue's Panel open: where the issues are listed with `sessionIssues`. */
export function healthPeekHref(projectId: string, days: WindowDays, peek: string): string {
  return `${agentHealthHref(projectId, days)}&peek=${encodeURIComponent(peek)}`;
}

/**
 * One session told around an issue (Session issues' own page): the issue it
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
