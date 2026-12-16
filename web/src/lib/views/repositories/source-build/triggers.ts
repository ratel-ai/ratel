import { type ChangedPath, inFolder } from "../builder/domain/rebuild";
import type { RebuildLink } from "../builder/rebuild";
import type { CommitEvent } from "../webhook";
import type { StartSourceBuildInput } from "./build";

export type SourceTriggerDeps = {
  /** The code agents of the repository whose image Ratel builds (`ratel_build`). */
  agents(projectId: string, repositoryId: number): Promise<Array<{ id: string; folder: string }>>;
  /** The files that changed between two commits. */
  compare(link: RebuildLink, base: string, head: string): Promise<ChangedPath[]>;
  start(input: StartSourceBuildInput): Promise<{ build: { id: string }; reused: boolean }>;
};

export type SourceTriggerOutcome = {
  started: Array<{ codeAgentId: string; buildId: string; reused: boolean }>;
  skipped: Array<{ codeAgentId: string; why: string }>;
};

/**
 * Starts the source builds a change needs (decision build-on-ratel): a push to the default branch,
 * or a pull request from the repository itself, builds each `Build on Ratel` agent whose folder it
 * touches, at its commit. A push to another branch, a pull request from a fork and a pull request
 * of a link that takes none build nothing. One commit of an agent is built one time.
 */
export async function sourceBuildOnChange(
  link: RebuildLink,
  event: CommitEvent,
  deps: SourceTriggerDeps,
): Promise<SourceTriggerOutcome> {
  const outcome: SourceTriggerOutcome = { started: [], skipped: [] };
  if (event.kind === "push" && event.branch !== link.defaultBranch) return outcome;
  if (
    event.kind === "pull_request" &&
    (event.fromFork || event.pullRequest === null || !link.pullRequests)
  ) {
    return outcome;
  }
  const agents = await deps.agents(link.projectId, event.repositoryId);
  if (agents.length === 0) return outcome;
  // No base (a new branch): every agent counts as touched.
  const files: ChangedPath[] | null = event.baseSha
    ? await deps.compare(link, event.baseSha, event.sha)
    : null;
  for (const agent of agents) {
    const touched =
      files === null ||
      files.some(
        (file) =>
          inFolder(agent.folder, file.path) ||
          (file.previousPath !== undefined && inFolder(agent.folder, file.previousPath)),
      );
    if (!touched) {
      outcome.skipped.push({ codeAgentId: agent.id, why: "no file of the agent's folder changed" });
      continue;
    }
    const { build, reused } = await deps.start({
      projectId: link.projectId,
      codeAgentId: agent.id,
      commitSha: event.sha,
      trigger: event.kind,
      pullRequest: event.pullRequest,
      branch: event.branch,
      // A push's title is its commit message: only a pull request's title names the change.
      pullRequestTitle: event.kind === "pull_request" ? event.title : null,
    });
    outcome.started.push({ codeAgentId: agent.id, buildId: build.id, reused });
  }
  return outcome;
}
