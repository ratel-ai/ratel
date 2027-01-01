import type { CompareRefusal } from "@/lib/views/evals/domain/compare";
import type { GitHubApp } from "../github/port";
import type { Check, CheckLink, CheckRun, CheckStore } from "./check";
import {
  type CommentLinks,
  type Comparisons,
  commentMarkerOf,
  type RunComparison,
  renderComment,
} from "./comment";

/**
 * Writes the PR comment: one comment per pull request, found again by its marker and rewritten at
 * each state. It shows the newest check that has something to say (`hasNews`) or already wrote it.
 * So a check that wrote the comment also writes its end, whatever it finds later, a newer commit
 * with nothing to say does not stop that, and an older check never covers a newer one.
 */

export type PostDeps = {
  app: GitHubApp | null;
  link(projectId: string, repositoryId: number): Promise<CheckLink | null>;
  checks: Pick<CheckStore, "get" | "update" | "ofPullRequest">;
  /** The comparison of a run's two experiments; null while one runs. */
  compare(projectId: string, run: CheckRun): Promise<RunComparison | CompareRefusal | null>;
  links: CommentLinks;
  /** The product event, once a comment is written. */
  track?(input: { projectId: string; state: string; created: boolean }): Promise<void>;
};

export type PostResult = { posted: true; commentId: number } | { posted: false; reason: string };

/** The writes of one call: the comment is read again after each one. */
const MAX_WRITES = 3;

/** Writes the comment of the pull request of this check, after a change of the check. */
export async function postComment(checkId: string, deps: PostDeps): Promise<PostResult> {
  const check = await deps.checks.get(checkId);
  if (!check) return { posted: false, reason: "no such check" };
  let shown = await shownCheck(check, deps);
  if (!shown) return { posted: false, reason: "the pull request has nothing to comment" };
  if (shown === "newer") return { posted: false, reason: "a newer check writes it" };
  if (!deps.app) return { posted: false, reason: "no GitHub App" };
  const link = await deps.link(check.projectId, check.repositoryId);
  if (!link || link.installationId === null) return { posted: false, reason: "not installed" };

  const repository = { installationId: link.installationId, fullName: link.fullName };
  for (let write = 1; ; write += 1) {
    const commentId = await writeComment(shown, deps.app, repository, deps);
    // Another check, or another state of this one, can have written during this write.
    const [now] = (await commentOrder(check, deps)).filter(writesComment);
    if (!now || write === MAX_WRITES || sameComment(now, shown)) return { posted: true, commentId };
    shown = now;
  }
}

async function writeComment(
  check: Check,
  app: GitHubApp,
  repository: { installationId: number; fullName: string },
  deps: PostDeps,
): Promise<number> {
  const comparisons: Record<string, RunComparison | CompareRefusal | null> = {};
  for (const run of check.runs) {
    comparisons[run.evalId] =
      run.before && run.after ? await deps.compare(check.projectId, run) : null;
  }
  const body = renderComment(check, comparisons as Comparisons, deps.links);
  const comment = await app.upsertIssueComment(
    repository,
    check.pullRequest,
    commentMarkerOf(check.projectId),
    body,
  );
  if (check.commentId !== comment.id) await deps.checks.update(check.id, { commentId: comment.id });
  await deps
    .track?.({ projectId: check.projectId, state: check.state, created: check.commentId === null })
    .catch(() => undefined);
  return comment.id;
}

/** The check that the comment shows, when this one may write it. Null: no check has a comment. */
async function shownCheck(check: Check, deps: PostDeps): Promise<Check | "newer" | null> {
  const checks = await commentOrder(check, deps);
  const position = checks.findIndex(writesComment);
  if (position < 0) return null;
  return position < checks.findIndex(({ id }) => id === check.id) ? "newer" : checks[position];
}

/** The newest first. */
function commentOrder({ projectId, repositoryId, pullRequest }: Check, deps: PostDeps) {
  return deps.checks.ofPullRequest(projectId, repositoryId, pullRequest);
}

const writesComment = (check: Check) => check.commentId !== null || hasNews(check);

/**
 * Whether a check starts a comment. Most pull requests get none: only a change of an agent
 * (RAT-2216), or, in a repository where Ratel found no agent at all, an image of the head commit
 * with evals to run. The selection names a sandbox once the commit has a version.
 */
function hasNews({ selection }: Check): boolean {
  if (!selection) return false;
  if ((selection.agents ?? []).length > 0) return true;
  const image = selection.sandbox !== undefined;
  return selection.noAgentFound === true && image && selection.evals.length > 0;
}

/** Whether the comment of two reads of the checks is the same. */
function sameComment(left: Check, right: Check): boolean {
  const said = ({ id, state, reason, selection, runs, sourceBuildId }: Check) =>
    JSON.stringify([id, state, reason, selection, runs, sourceBuildId]);
  return said(left) === said(right);
}
