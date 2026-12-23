import { type BoundReadDb, withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import {
  problemRowLimit,
  readOwnedTools,
  readProblemEvents,
} from "@/lib/readings/session-issues/queries";
import { analyzeProblems } from "@/lib/readings/trace-problems/analyze";
import type { ProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import { readAgentFoundRows, readIssueFindings, readModelReadRows } from "../issue-judge/store";
import { buildProblemsPage, EMPTY_PROBLEM_ANALYSIS, type ProblemsPageModel } from "./page-model";
import type { ProblemsQuery } from "./paths";
import { readRunSummaries } from "./run-summaries";
import { readArchivedIssueKeys } from "./stored";
import { WAITS } from "./waits";

/**
 * The Session issues page's one read, bounded by a statement timeout: the
 * window's events, the detectors over them, and the list the URL asks for.
 * Nothing is stored: every load reads the window again. The page wraps it in
 * `loadOrFallback`, so a failed read shows the error state.
 */

const DAY_MS = 86_400_000;

export interface ProblemsPageRequest {
  projectId: string;
  query: ProblemsQuery;
  now?: Date;
  /** The most rows the read takes; `TRACE_PROBLEMS_ROW_LIMIT` when left out. */
  rowLimit?: number;
  thresholds?: ProblemThresholds;
  /** List only issues whose cause the traces hold (`evidence.ts`). On unless a caller turns it off. */
  requireEvidence?: boolean;
  /** Leave tools that wait or delegate out of "got worse (slower)" (`sessionIssues`). Off unless a caller turns it on. */
  skipWaits?: boolean;
  /** Show more, each at the tier its traces hold (`sessionIssues`). Off unless a caller turns it on. */
  coverage?: boolean;
  /** Leave the archived issues out and list them apart (`sessionIssues`). Off unless a caller turns it on. */
  archive?: boolean;
  /** Read the issue judge's findings of the listed issues (`sessionIssueModel`). Off unless a caller turns it on: then none is read. */
  findings?: boolean;
  /** List the questions a model read, from storage (`sessionIssueModel`). Off unless a caller turns it on. */
  reads?: boolean;
  /** Show the Project Agent's work (`sessionIssueModel`): its checked findings and the issues it found. Off unless a caller turns it on. */
  agentWork?: boolean;
  /** Return where each issue happened (`whereabouts`), for the tasks it is matched to. Off unless a caller turns it on. */
  whereabouts?: boolean;
}

/** The window's events read and analyzed, against any database a bounded read runs on. */
export async function readProblemsPage(
  db: BoundReadDb,
  request: ProblemsPageRequest,
): Promise<ProblemsPageModel> {
  const { projectId, query } = request;
  const to = request.now ?? new Date();
  const from = new Date(to.getTime() - query.days * DAY_MS);
  const rowLimit = request.rowLimit ?? problemRowLimit();
  const { rows, truncated } = await readProblemEvents(db, projectId, { from, to }, rowLimit);
  const requireEvidence = request.requireEvidence !== false;
  const ownedTools = requireEvidence ? await readOwnedTools(db, projectId) : undefined;
  // Runs that ended without an answer are read from the runs' summaries, with the evidence check only.
  const runs = requireEvidence ? await readRunSummaries(db, projectId, { from, to }) : undefined;
  const archived = request.archive ? await readArchivedIssueKeys(projectId, db) : undefined;
  // Newest first: the last row is the oldest that was read.
  const since = rows.at(-1)?.at ?? from.getTime();
  // A burst is measured against the time the rows cover, not the window asked
  // for: events are kept 30 days, and a capped read stops short of its window.
  const analysis = analyzeProblems(rows, {
    windowMs: Math.max(to.getTime() - since, 0),
    requireEvidence,
    ...(ownedTools === undefined ? {} : { ownedTools }),
    ...(runs === undefined ? {} : { runs }),
    ...(request.thresholds ? { thresholds: request.thresholds } : {}),
    ...(request.skipWaits || request.coverage ? { waits: WAITS } : {}),
    ...(request.coverage ? { coverage: true } : {}),
    ...(request.whereabouts ? { whereabouts: true } : {}),
  });
  // The findings of the issues read, in one query; with the switch off nothing is read.
  const findings =
    request.findings || request.agentWork
      ? await readIssueFindings(
          projectId,
          analysis.problems.map((problem) => problem.id),
          db,
          { judge: request.findings === true, agent: request.agentWork === true },
        )
      : undefined;
  const reads = request.reads ? await readModelReadRows(projectId, db) : undefined;
  const found = request.agentWork ? await readAgentFoundRows(projectId, db) : undefined;
  const page = buildProblemsPage({
    projectId,
    query,
    analysis,
    capped: truncated ? { rowLimit, since } : null,
    ...(archived ? { archived } : {}),
    ...(findings ? { findings } : {}),
    ...(reads ? { reads } : {}),
    ...(found ? { found } : {}),
  });
  return analysis.whereabouts ? { ...page, whereabouts: analysis.whereabouts } : page;
}

/** The page's read under the statement timeout; throws on failure (the page falls back). */
export function loadProblemsPage(
  request: ProblemsPageRequest,
  db?: BoundReadDb,
): Promise<ProblemsPageModel> {
  return withStatementTimeout((tx) => readProblemsPage(tx, request), {
    operation: "session_issues_page",
    ...(db ? { db } : {}),
  });
}

/** What the page shows when its read failed: its frame and an error, never an empty project. */
export function unavailableProblemsPage(
  projectId: string,
  query: ProblemsQuery,
): ProblemsPageModel {
  return {
    ...buildProblemsPage({ projectId, query, analysis: EMPTY_PROBLEM_ANALYSIS }),
    state: "unavailable",
  };
}
