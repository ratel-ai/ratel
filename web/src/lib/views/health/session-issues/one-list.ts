import { type BoundReadDb, withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { getLogger } from "@/lib/platform/logger";
import type { Organization } from "@/lib/platform/organizations";
import type { WindowDays } from "@/lib/readings/trace-signals/view";
import type { IssueInput } from "@/lib/views/fixes/build";
import type { FoundIssueRow } from "../issue-judge/found-rows";
import type { ReadIssueRow } from "../issue-judge/read-questions";
import { type ArchivedHealthIssue, loadArchivedHealthIssues } from "./archived";
import { archivedHealthGroups } from "./archived-groups";
import type { IssueFixLink } from "./fix-links";
import { loadProblemsPage } from "./page-load";
import {
  type ArchivedIssueRow,
  FOCUS_TARGET,
  type IssueRow,
  type ProblemsPageModel,
} from "./page-model";
import { DEFAULT_PROBLEMS_QUERY, type ProblemsQuery, problemsHref } from "./paths";
import {
  type HealthIssueRows,
  healthIssueRows,
  isHealthRow,
  loadHealthIssues,
  type OneListRow,
  oneIssueList,
} from "./signal-rows";

/**
 * The one issue list (`sessionIssues`): Agent health's own issues and the session issues
 * as rows of one shape, each under one of the 7 groups, in one order. An issue of Agent health
 * that a session issue already tells is folded into it (named in its Panel), not a second row.
 * Agent health shows it in place of its two sections; the Session issues page shows it in full.
 */

const logger = getLogger("health/session-issues/one-list");

/** The figure each sort reads from a session row, as the page orders by it. */
export function sessionFigure(sort: string): (row: IssueRow) => number | null {
  if (sort === "sessions") return (row) => row.sessions;
  if (sort === "times") return (row) => row.occurrences;
  // The default order, in the one unit both sources count: calls affected.
  return (row) => row.waste?.wastedCalls ?? null;
}

/** The calls a row of the one list counts: a session issue's wasted calls, or Agent health's own count; null for none. */
export function rowCalls(row: OneListRow<IssueRow>): number | null {
  const calls = isHealthRow(row) ? (row.calls ?? null) : (row.waste?.wastedCalls ?? null);
  return calls !== null && calls > 0 ? calls : null;
}

/** The Pareto over both sources, counted in calls. */
export interface OneListPareto {
  /** By row id: its share of the calls that go wrong, for the rows counted in calls; they add up to 1. */
  shares: ReadonlyMap<string, number>;
  /** The few behind {@link FOCUS_TARGET} of those calls, by id, with their rank: Fix first. */
  fixFirst: ReadonlyMap<string, number>;
  /** How many rows are counted in calls. */
  counted: number;
  /** How many rows the list holds, counted in calls or not. */
  listed: number;
  /** The few's part of the calls, in [0, 1]. */
  share: number;
}

/** The few rows behind most of the calls that go wrong, as `vitalFew` takes them. Pure. */
export function oneListPareto(rows: readonly OneListRow<IssueRow>[]): OneListPareto {
  return paretoOfCalls(rows.map((row) => ({ id: row.id, calls: rowCalls(row) })));
}

/** The same Pareto over any listed items, each with the calls it counts (null: not counted in calls). Pure. */
export function paretoOfCalls(
  rows: readonly { id: string; calls: number | null }[],
): OneListPareto {
  const counted = rows
    .map((row, index) => ({
      id: row.id,
      calls: row.calls !== null && row.calls > 0 ? row.calls : null,
      index,
    }))
    .filter((one): one is { id: string; calls: number; index: number } => one.calls !== null)
    .sort((a, b) => b.calls - a.calls || a.index - b.index);
  const total = counted.reduce((sum, one) => sum + one.calls, 0);
  const shares = new Map(counted.map((one) => [one.id, total > 0 ? one.calls / total : 0]));
  const fixFirst = new Map<string, number>();
  let share = 0;
  for (const one of counted) {
    if (fixFirst.size > 0 && share >= FOCUS_TARGET) break;
    fixFirst.set(one.id, fixFirst.size + 1);
    share += shares.get(one.id) ?? 0;
  }
  return {
    shares,
    fixFirst,
    counted: counted.length,
    listed: rows.length,
    share: Math.min(1, share),
  };
}

const issues = (count: number) => `${count} ${count === 1 ? "issue" : "issues"}`;

/**
 * The Pareto as one sentence: "3 of 16 issues cause 80% of the calls that go wrong. Fix these
 * first." Its count is the number of Fix first rows. When some listed rows count no calls, it says
 * how many it covers and how many it leaves out, and never says "all". Null with no row listed.
 */
export function paretoSentence(
  pareto: OneListPareto,
  /** Archived issues (`sessionIssues`): not counted, and the sentence says how many. */
  archived = 0,
): string | null {
  const sentence = paretoCore(pareto);
  if (archived <= 0) return sentence;
  const left = `${issues(archived)} archived ${archived === 1 ? "is" : "are"} left out.`;
  return sentence ? `${sentence} ${left}` : left;
}

function paretoCore({ fixFirst, counted, listed, share }: OneListPareto): string | null {
  const few = fixFirst.size;
  const left = Math.max(0, listed - counted);
  if (listed === 0) return null;
  if (few === 0)
    return listed === 1
      ? "This issue is not counted in calls, so it is not marked Fix first."
      : `None of the ${issues(listed)} here is counted in calls, so none is marked Fix first.`;
  const them = few === 1 ? "it" : "these";
  const percent = `${Math.round(share * 100)}%`;
  const verb = few === 1 ? "causes" : "cause";
  if (left === 0) {
    if (few === counted)
      return few === 1
        ? "1 issue causes all the calls that go wrong. Fix it first."
        : `These ${few} issues cause all the calls that go wrong. Fix ${them} first.`;
    return `${few} of ${issues(counted)} ${verb} ${percent} of the calls that go wrong. Fix ${them} first.`;
  }
  const rest = `${left} more ${left === 1 ? "is" : "are"} not counted in calls.`;
  if (counted === 1)
    return `Only 1 issue here is counted in calls: it causes ${percent} of the failed calls counted. Fix it first. ${rest}`;
  return `Of the ${issues(counted)} counted in calls, ${few} ${verb} ${percent} of the failed calls. Fix ${them} first. ${rest}`;
}

/** The page's rows and Agent health's in one order, the query's. Empty when the page has no list. */
export function oneListRows(
  page: ProblemsPageModel,
  health: HealthIssueRows | null,
  query: ProblemsQuery = page.query,
): OneListRow<IssueRow>[] {
  const session = page.state === "ready" ? page.list.rows : [];
  // A kind narrows to session issues; a group narrows both.
  const rows = (health?.rows ?? []).filter(
    (row) => query.kind === null && (query.group === null || row.group === query.group),
  );
  return oneIssueList(session, rows, {
    by: query.sort,
    dir: query.dir,
    figure: sessionFigure(query.sort),
  });
}

/** What is archived (`sessionIssues`), for "Archived (N)" under the list. */
export interface ArchivedIssues {
  session: readonly ArchivedIssueRow[];
  health: readonly ArchivedHealthIssue[];
  /** Questions a model read (`sessionIssueModel`), archived. */
  reads?: readonly ReadIssueRow[];
  /** Issues Ratel's agent found (`sessionIssueModel`), archived. */
  found?: readonly FoundIssueRow[];
}

/** How many issues are archived, as "Archived (N)" lists them: Agent health's one per kind. */
export const archivedCount = (archived: ArchivedIssues | null | undefined): number =>
  archived
    ? archived.session.length +
      archivedHealthGroups(archived.health).length +
      (archived.reads?.length ?? 0) +
      (archived.found?.length ?? 0)
    : 0;

export interface OneIssueListModel {
  page: ProblemsPageModel;
  /** Agent health's rows and the issues folded into session issues; null when they were not read. */
  health: HealthIssueRows | null;
  /** Both sources, in the page's default order. */
  rows: readonly OneListRow<IssueRow>[];
  /** Each issue's fix on Fixes, by row id; null when the fixes were not read. */
  fixLinks: Readonly<Record<string, IssueFixLink>> | null;
  /** The Session issues page on the same window. */
  href: string;
  /** What is archived; null with `sessionIssues` off (nothing of archiving shows). */
  archived?: ArchivedIssues | null;
}

/**
 * Whether Agent health shows the one list: it was read and its page is ready. Otherwise the page
 * shows its two sections, the Session issues row among them. Pure.
 */
export function oneListShown(
  list: OneIssueListModel | null,
): list is OneIssueListModel & { page: { state: "ready" } } {
  return list !== null && list.page.state === "ready";
}

/** The list from a read page and Agent health's open issues. Pure. */
export function buildOneIssueList(
  page: ProblemsPageModel,
  issues: readonly IssueInput[] | null,
  fixLinks: Readonly<Record<string, IssueFixLink>> | null,
  archivedHealth: readonly ArchivedHealthIssue[] | null = null,
): OneIssueListModel {
  const health =
    issues && page.state === "ready"
      ? healthIssueRows(page.projectId, issues, page.list.rows, {
          oneList: true,
          ...(page.unlisted ? { unlisted: page.unlisted } : {}),
        })
      : null;
  return {
    page,
    health,
    rows: oneListRows(page, health),
    fixLinks,
    href: problemsHref(page.projectId, { days: page.query.days }),
    ...(page.archived !== undefined
      ? {
          archived: {
            session: page.archived,
            health: archivedHealth ?? [],
            ...(page.archivedReads ? { reads: page.archivedReads } : {}),
            ...(page.archivedFound ? { found: page.archivedFound } : {}),
          },
        }
      : {}),
  };
}

export interface OneIssueListRequest {
  projectId: string;
  organization: Organization;
  windowDays: WindowDays;
  skipWaits?: boolean;
  coverage?: boolean;
  fixLinks?: Readonly<Record<string, IssueFixLink>> | null;
  /** Leave archived issues out and list them apart (`sessionIssues`). */
  archive?: boolean;
  /**
   * List the questions a model read (`sessionIssueModel`). The issue judge's findings are not
   * read: Agent health lists a session issue only with its fix, and has no place for them.
   */
  reads?: boolean;
  /** List the issues Ratel's agent found (`sessionIssueModel`). */
  agentWork?: boolean;
  /** Return where each issue happened, for the tasks it is matched to (`task-issues/`). */
  whereabouts?: boolean;
  /** The end of the window; now when left out. */
  now?: Date;
}

/** Agent health's read of the list: the page's own read, and Agent health's open issues. Throws on failure. */
export async function loadOneIssueList(
  request: OneIssueListRequest,
  db?: BoundReadDb,
): Promise<OneIssueListModel> {
  const query = { ...DEFAULT_PROBLEMS_QUERY, days: request.windowDays };
  const [page, issues, archivedHealth] = await Promise.all([
    loadProblemsPage(
      {
        projectId: request.projectId,
        query,
        ...(request.skipWaits ? { skipWaits: true } : {}),
        ...(request.coverage ? { coverage: true } : {}),
        ...(request.archive ? { archive: true } : {}),
        ...(request.reads ? { reads: true } : {}),
        ...(request.agentWork ? { agentWork: true } : {}),
        ...(request.whereabouts ? { whereabouts: true } : {}),
        ...(request.now ? { now: request.now } : {}),
      },
      db,
    ),
    // Not read, the session issues stand alone.
    loadHealthIssues(request.projectId, request.organization, db).catch((err: unknown) => {
      logger.warn({ err, project_id: request.projectId }, "one issue list health read failed");
      return null;
    }),
    request.archive
      ? withStatementTimeout((tx) => loadArchivedHealthIssues(request.projectId, tx), {
          operation: "one_issue_list_archived_health",
          ...(db ? { db } : {}),
        }).catch((err: unknown) => {
          logger.warn(
            { err, project_id: request.projectId },
            "one issue list archived read failed",
          );
          return [] as ArchivedHealthIssue[];
        })
      : Promise.resolve(null),
  ]);
  return buildOneIssueList(page, issues, request.fixLinks ?? null, archivedHealth);
}
