import { getDb } from "@/lib/platform/db/client";
import { type Check, type CheckStore, short } from "./check";
import { compareUrl } from "./comment";
import { checkStore } from "./store";

/**
 * The pull request checks of a project, as Settings > Repositories and the MCP operation
 * `pull_request_check_list` show them: no row content, only names, states and links.
 */

export type PullRequestCheckView = {
  id: string;
  repositoryId: number;
  pullRequest: number;
  headSha: string;
  baseSha: string;
  state: Check["state"];
  reason: string | null;
  /** The selected evals, each with why. */
  evals: Array<{ id: string; name: string; reasons: string[] }>;
  untestedTools: string[];
  runs: Array<{
    evalId: string;
    eval: string;
    before: string | null;
    after: string | null;
    reused: boolean;
    error: string | null;
    /** The comparison page of the two runs, relative to the app's origin. */
    compareHref: string | null;
  }>;
  beforeVersionId: string | null;
  afterVersionId: string | null;
  commentId: number | null;
  createdAt: string;
};

export const MAX_LISTED_CHECKS = 50;

export async function listPullRequestChecks(
  projectId: string,
  options: { repositoryId?: number; limit?: number } = {},
  store: Pick<CheckStore, "recent"> = checkStore(getDb()),
): Promise<PullRequestCheckView[]> {
  const limit = Math.min(options.limit ?? 20, MAX_LISTED_CHECKS);
  const checks = await store.recent(projectId, options.repositoryId ? MAX_LISTED_CHECKS : limit);
  return checks
    .filter(
      (one) => options.repositoryId === undefined || one.repositoryId === options.repositoryId,
    )
    .slice(0, limit)
    .map(view);
}

function view(check: Check): PullRequestCheckView {
  return {
    id: check.id,
    repositoryId: check.repositoryId,
    pullRequest: check.pullRequest,
    headSha: check.headSha,
    baseSha: check.baseSha,
    state: check.state,
    reason: check.reason,
    evals: (check.selection?.evals ?? []).map(({ id, name, reasons }) => ({ id, name, reasons })),
    untestedTools: check.selection?.untestedTools ?? [],
    runs: check.runs.map((run) => ({
      ...run,
      compareHref: run.before && run.after ? compareUrl(check, run, { origin: "" }) : null,
    })),
    beforeVersionId: check.beforeVersionId,
    afterVersionId: check.afterVersionId,
    commentId: check.commentId,
    createdAt: check.createdAt.toISOString(),
  };
}

/** One line for a check, `#12 at abc1234: done`. */
export function checkLine(check: Pick<Check, "pullRequest" | "headSha" | "state">): string {
  return `#${check.pullRequest} at ${short(check.headSha)}: ${check.state}`;
}
