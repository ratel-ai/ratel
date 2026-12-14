/**
 * The commit of a trace the SDK sent none for (decision commit-attribute). Pure: the drain step
 * `trace_commits` gives it the trace and the GitHub events of its code agent's repository.
 *
 * - The newest successful deployment (source `deployment`) (`deployment_status` `success`) at or before the trace start:
 *   confidence 0.7. When the trace and the deployment both name an environment, they must match,
 *   and a match is 0.8; a deployment in another environment is passed over. A trace with no
 *   environment takes only the deployments of the default branch: a pull request's preview is not
 *   its commit.
 * - Else the newest push to the repository's default branch at or before the trace start: 0.4,
 *   source `inferred` (a guess from the time).
 * - Else no commit.
 */

export type InferenceTrace = {
  startedAt: Date;
  /** The trace's `deployment.environment`, when it has one. */
  environment: string | null;
};

/** A successful deployment of a commit, and whether its ref is the default branch. */
export type DeploymentCandidate = {
  sha: string;
  environment: string | null;
  occurredAt: Date;
  onDefaultBranch: boolean;
};
/** A push to the default branch, by its new head. */
export type PushCandidate = { sha: string; occurredAt: Date };

/** The commit, and what gave it: a deployment GitHub reported, or a push (a guess from the time). */
export type InferredCommit = { sha: string; confidence: number; from: "deployment" | "push" };

export const DEPLOYMENT_CONFIDENCE = 0.7;
export const ENVIRONMENT_MATCH_CONFIDENCE = 0.8;
export const PUSH_CONFIDENCE = 0.4;

export function inferCommit(
  trace: InferenceTrace,
  deployments: readonly DeploymentCandidate[],
  pushes: readonly PushCandidate[],
): InferredCommit | null {
  const environment = normalized(trace.environment);
  const deployment = newestBefore(
    deployments.filter((candidate) => {
      if (!environment) return candidate.onDefaultBranch;
      const other = normalized(candidate.environment);
      return !other || other === environment;
    }),
    trace.startedAt,
  );
  if (deployment) {
    const matched = environment !== null && normalized(deployment.environment) === environment;
    return {
      sha: deployment.sha,
      confidence: matched ? ENVIRONMENT_MATCH_CONFIDENCE : DEPLOYMENT_CONFIDENCE,
      from: "deployment",
    };
  }
  const push = newestBefore(pushes, trace.startedAt);
  return push ? { sha: push.sha, confidence: PUSH_CONFIDENCE, from: "push" } : null;
}

/** The newest candidate at or before `at`. */
function newestBefore<T extends { occurredAt: Date }>(
  candidates: readonly T[],
  at: Date,
): T | null {
  let newest: T | null = null;
  for (const candidate of candidates) {
    if (candidate.occurredAt.getTime() > at.getTime()) continue;
    if (!newest || candidate.occurredAt.getTime() > newest.occurredAt.getTime()) newest = candidate;
  }
  return newest;
}

function normalized(environment: string | null): string | null {
  const value = environment?.trim().toLowerCase();
  return value ? value : null;
}
