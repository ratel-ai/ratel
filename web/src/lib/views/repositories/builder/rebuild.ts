import type { CommitEvent } from "../webhook";
import type { SandboxBuild } from "./build-ports";
import { type ChangedPath, decideRebuild } from "./domain/rebuild";
import type { RequestBuildInput } from "./service";

/** A linked repository as the rebuild reads it. */
export type RebuildLink = {
  projectId: string;
  defaultBranch: string;
  installationId: number | null;
  fullName: string;
  /** The link takes pull requests (`project_repositories.pull_requests`). */
  pullRequests: boolean;
};

export type RebuildDeps = {
  /** Whether this deployment builds simulated sandboxes (`sandboxBuilderAvailable`). */
  /** Whether the project's builds have a builder (`sandboxBuilderAvailable`). */
  available(projectId: string): boolean | Promise<boolean>;
  /** The code agents of the repository on the `simulated` path. */
  simulatedAgents(
    projectId: string,
    repositoryId: number,
  ): Promise<Array<{ id: string; folder: string }>>;
  /** The files that changed between two commits, with their patches. */
  compare(link: RebuildLink, base: string, head: string): Promise<ChangedPath[]>;
  request(input: RequestBuildInput): Promise<SandboxBuild>;
};

export type RebuildOutcome = {
  started: Array<{ codeAgentId: string; buildId: string; why: string }>;
  skipped: Array<{ codeAgentId: string; why: string }>;
  /** Set when nothing was asked for: this deployment has no builder (the open-source edition). */
  refused?: "builder_unavailable";
};

/**
 * Starts the builds a change needs (decision rebuild-rule): a push to the default branch builds
 * each `simulated` code agent whose folder it touches; a pull request from the repository itself
 * builds one only when it changes a tool definition or a dependency manifest in its folder. A push
 * to another branch, a pull request from a fork and a pull request of a link that takes none build
 * nothing. Without a builder nothing is asked for, and the outcome says `builder_unavailable`.
 */
export async function rebuildOnChange(
  link: RebuildLink,
  event: CommitEvent,
  deps: RebuildDeps,
): Promise<RebuildOutcome> {
  const outcome: RebuildOutcome = { started: [], skipped: [] };
  if (!(await deps.available(link.projectId)))
    return { ...outcome, refused: "builder_unavailable" };
  if (event.kind === "push" && event.branch !== link.defaultBranch) return outcome;
  if (
    event.kind === "pull_request" &&
    (event.fromFork || event.pullRequest === null || !link.pullRequests)
  ) {
    return outcome;
  }
  const agents = await deps.simulatedAgents(link.projectId, event.repositoryId);
  if (agents.length === 0) return outcome;
  // No base (a new branch): every file counts as changed.
  const files: ChangedPath[] = event.baseSha
    ? await deps.compare(link, event.baseSha, event.sha)
    : agents.map((agent) => ({ path: agent.folder ? `${agent.folder}/` : "" }));
  for (const agent of agents) {
    const decision = decideRebuild(event.kind, agent.folder, files);
    if (!decision.build) {
      outcome.skipped.push({ codeAgentId: agent.id, why: decision.why });
      continue;
    }
    const build = await deps.request({
      projectId: link.projectId,
      codeAgentId: agent.id,
      commitSha: event.sha,
      trigger: event.kind,
      pullRequest: event.pullRequest,
      branch: event.branch,
      // A push's title is its commit message: only a pull request's title names the change.
      pullRequestTitle: event.kind === "pull_request" ? event.title : null,
    });
    outcome.started.push({ codeAgentId: agent.id, buildId: build.id, why: decision.why });
  }
  return outcome;
}
