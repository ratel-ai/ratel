import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import { getLogger } from "@/lib/platform/logger";
import type { Organization } from "@/lib/platform/organizations";
import type { WindowDays } from "@/lib/readings/trace-signals/view";
import type { IssueInput } from "@/lib/views/fixes/build";
import type { IssueFixLink } from "./fix-links";
import { loadProblemsPage } from "./page-load";
import type { IssueRow, ProblemsPageModel } from "./page-model";
import { DEFAULT_PROBLEMS_QUERY, type ProblemsQuery, problemsHref } from "./paths";
import {
  type HealthIssueRows,
  healthIssueRows,
  loadHealthIssues,
  type OneListRow,
  oneIssueList,
} from "./signal-rows";

/**
 * The one issue list (`healthOneIssueList`): Agent health's own issues and the session issues
 * as rows of one shape, each under one of the 7 groups, in one order. An issue of Agent health
 * that a session issue already tells is folded into it (named in its Panel), not a second row.
 * Agent health shows it in place of its two sections; the Session issues page shows it in full.
 */

const logger = getLogger("health/session-issues/one-list");

/** The figure each sort reads from a session row, as the page orders by it. */
export function sessionFigure(sort: string): (row: IssueRow) => number | null {
  if (sort === "sessions") return (row) => row.sessions;
  if (sort === "times") return (row) => row.occurrences;
  return (row) => row.waste?.share ?? null;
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
}

/** The list from a read page and Agent health's open issues. Pure. */
export function buildOneIssueList(
  page: ProblemsPageModel,
  issues: readonly IssueInput[] | null,
  fixLinks: Readonly<Record<string, IssueFixLink>> | null,
): OneIssueListModel {
  const health =
    issues && page.state === "ready"
      ? healthIssueRows(page.projectId, issues, page.list.rows, { oneList: true })
      : null;
  return {
    page,
    health,
    rows: oneListRows(page, health),
    fixLinks,
    href: problemsHref(page.projectId, { days: page.query.days }),
  };
}

export interface OneIssueListRequest {
  projectId: string;
  organization: Organization;
  windowDays: WindowDays;
  skipWaits?: boolean;
  coverage?: boolean;
  fixLinks?: Readonly<Record<string, IssueFixLink>> | null;
}

/** Agent health's read of the list: the page's own read, and Agent health's open issues. Throws on failure. */
export async function loadOneIssueList(
  request: OneIssueListRequest,
  db?: BoundReadDb,
): Promise<OneIssueListModel> {
  const query = { ...DEFAULT_PROBLEMS_QUERY, days: request.windowDays };
  const [page, issues] = await Promise.all([
    loadProblemsPage(
      {
        projectId: request.projectId,
        query,
        ...(request.skipWaits ? { skipWaits: true } : {}),
        ...(request.coverage ? { coverage: true } : {}),
      },
      db,
    ),
    // Not read, the session issues stand alone.
    loadHealthIssues(request.projectId, request.organization, db).catch((err: unknown) => {
      logger.warn({ err, project_id: request.projectId }, "one issue list health read failed");
      return null;
    }),
  ]);
  return buildOneIssueList(page, issues, request.fixLinks ?? null);
}
