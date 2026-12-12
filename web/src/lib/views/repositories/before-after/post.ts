import type { CompareRefusal, Comparison } from "@/lib/views/evals/domain/compare";
import type { GitHubApp } from "../github/port";
import type { CheckLink, CheckRun, CheckStore } from "./check";
import { type CommentLinks, type Comparisons, commentMarkerOf, renderComment } from "./comment";

/**
 * Writes the PR comment of a check: one comment per pull request, found again by its marker and
 * rewritten at each state. Only a check whose change changes an agent writes it, and only the
 * newest check of the pull request, so a late older one never covers a newer result. A newer
 * commit that changes no agent writes nothing: the comment of the earlier one stays as it was.
 */

export type PostDeps = {
  app: GitHubApp | null;
  link(projectId: string, repositoryId: number): Promise<CheckLink | null>;
  checks: Pick<CheckStore, "get" | "update" | "newest">;
  /** The comparison of a run's two experiments; null while one runs. */
  compare(projectId: string, run: CheckRun): Promise<Comparison | CompareRefusal | null>;
  links: CommentLinks;
  /** The product event, once a comment is written. */
  track?(input: { projectId: string; state: string; created: boolean }): Promise<void>;
};

export type PostResult = { posted: true; commentId: number } | { posted: false; reason: string };

export async function postComment(checkId: string, deps: PostDeps): Promise<PostResult> {
  const check = await deps.checks.get(checkId);
  if (!check) return { posted: false, reason: "no such check" };
  // Only a change of an agent is commented (RAT-2216). A comment of an earlier commit stays.
  if ((check.selection?.agents ?? []).length === 0) {
    return { posted: false, reason: "the change changes no agent" };
  }
  if (!deps.app) return { posted: false, reason: "no GitHub App" };
  const link = await deps.link(check.projectId, check.repositoryId);
  if (!link || link.installationId === null) return { posted: false, reason: "not installed" };
  const newest = await deps.checks.newest(check.projectId, check.repositoryId, check.pullRequest);
  if (newest?.id !== check.id) return { posted: false, reason: "a newer check writes it" };

  const comparisons: Record<string, Comparison | CompareRefusal | null> = {};
  for (const run of check.runs) {
    comparisons[run.evalId] =
      run.before && run.after ? await deps.compare(check.projectId, run) : null;
  }
  const body = renderComment(check, comparisons as Comparisons, deps.links);
  const comment = await deps.app.upsertIssueComment(
    { installationId: link.installationId, fullName: link.fullName },
    check.pullRequest,
    commentMarkerOf(check.projectId),
    body,
  );
  if (check.commentId !== comment.id) await deps.checks.update(check.id, { commentId: comment.id });
  await deps
    .track?.({ projectId: check.projectId, state: check.state, created: check.commentId === null })
    .catch(() => undefined);
  return { posted: true, commentId: comment.id };
}
