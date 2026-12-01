import { type DeploymentCandidate, inferCommit, type PushCandidate } from "./infer-commit";
import type { TraceCommitRow } from "./schema";

/**
 * Records the commit of each new trace, for the projects with `githubRepositories` on that link a
 * repository. The drain runs it each minute. First, the traces that carry the standard property
 * `commit` (the span or resource attribute `vcs.ref.head.revision`): source `attribute`. Then the
 * traces of an agent key linked to a code agent that still have no commit: source `inferred`, from
 * the GitHub events of the code agent's repository (`infer-commit.ts`). An attribute replaces an
 * inferred commit; nothing replaces an `attribute` or a `manual` one.
 */

/**
 * How far back a run looks, by the time a trace summary was last written: the drain runs each
 * minute, so an hour covers a drain that stopped for a while, on the summaries' update index.
 */
export const TRACE_COMMIT_LOOKBACK_MS = 60 * 60_000;
/** The most traces one run records for one project. */
export const TRACE_COMMIT_BATCH = 500;

const SHA = /^[0-9a-f]{7,40}$/;

export type PendingTrace = { traceId: string; commit: string };

/** A trace of a linked agent key with no commit, and the repository of its code agent. */
export type UnattributedTrace = {
  traceId: string;
  startedAt: Date;
  environment: string | null;
  repositoryId: number;
};

/** The events of a repository the inference reads: successful deployments, default-branch pushes. */
export type CommitEvents = { deployments: DeploymentCandidate[]; pushes: PushCandidate[] };

export type TraceCommitDeps = {
  /** The projects that link at least one repository. */
  projectsWithLinks(): Promise<string[]>;
  enabled(projectId: string): Promise<boolean>;
  /**
   * The traces written since `since` with a `commit` property and no recorded commit (or an
   * inferred one), at most `limit`.
   */
  pendingTraces(projectId: string, since: Date, limit: number): Promise<PendingTrace[]>;
  /**
   * The traces written since `since` whose agent key is linked to a code agent and that have no
   * recorded commit, at most `limit`.
   */
  unattributedTraces(projectId: string, since: Date, limit: number): Promise<UnattributedTrace[]>;
  /** A repository's successful deployments and pushes to its default branch, up to `until`. */
  commitEvents(projectId: string, repositoryId: number, until: Date): Promise<CommitEvents>;
  /** The linked repository a commit belongs to, or null when Ratel does not know it. */
  repositoryOf(projectId: string, sha: string): Promise<number | null>;
  /**
   * Writes each row unless the trace has a commit already. An `attribute` row replaces an
   * `inferred` one; nothing else is replaced.
   */
  insert(rows: readonly Omit<TraceCommitRow, "decidedAt">[], now: Date): Promise<number>;
  now(): Date;
};

/** The commit a property value names: 7 to 40 hex characters, lower case; null otherwise. */
export function commitSha(value: string): string | null {
  const sha = value.trim().toLowerCase();
  return SHA.test(sha) ? sha : null;
}

export async function recordTraceCommits(
  deps: TraceCommitDeps,
): Promise<{ projects: number; recorded: number; inferred: number }> {
  const now = deps.now();
  const since = new Date(now.getTime() - TRACE_COMMIT_LOOKBACK_MS);
  let projects = 0;
  let recorded = 0;
  let inferred = 0;
  for (const projectId of await deps.projectsWithLinks()) {
    if (!(await deps.enabled(projectId))) continue;
    projects++;
    const pending = await deps.pendingTraces(projectId, since, TRACE_COMMIT_BATCH);
    const repositories = new Map<string, number | null>();
    const rows: Omit<TraceCommitRow, "decidedAt">[] = [];
    for (const trace of pending) {
      const sha = commitSha(trace.commit);
      if (!sha) continue;
      if (!repositories.has(sha)) repositories.set(sha, await deps.repositoryOf(projectId, sha));
      rows.push({
        projectId,
        traceId: trace.traceId,
        sha,
        source: "attribute",
        confidence: 1,
        repositoryId: repositories.get(sha) ?? null,
      });
    }
    recorded += await deps.insert(rows, now);
    inferred += await inferTraceCommits(projectId, since, now, deps);
  }
  return { projects, recorded, inferred };
}

/** Infers the commit of a project's traces that have none (decision commit-attribute). */
async function inferTraceCommits(
  projectId: string,
  since: Date,
  now: Date,
  deps: TraceCommitDeps,
): Promise<number> {
  const traces = await deps.unattributedTraces(projectId, since, TRACE_COMMIT_BATCH);
  if (traces.length === 0) return 0;
  const events = new Map<number, CommitEvents>();
  for (const repositoryId of new Set(traces.map((trace) => trace.repositoryId))) {
    const until = new Date(
      Math.max(
        ...traces
          .filter((trace) => trace.repositoryId === repositoryId)
          .map((trace) => trace.startedAt.getTime()),
      ),
    );
    events.set(repositoryId, await deps.commitEvents(projectId, repositoryId, until));
  }
  const rows: Omit<TraceCommitRow, "decidedAt">[] = [];
  for (const trace of traces) {
    const { deployments, pushes } = events.get(trace.repositoryId) ?? {
      deployments: [],
      pushes: [],
    };
    const commit = inferCommit(trace, deployments, pushes);
    if (!commit) continue;
    rows.push({
      projectId,
      traceId: trace.traceId,
      sha: commit.sha,
      source: "inferred",
      confidence: commit.confidence,
      repositoryId: trace.repositoryId,
    });
  }
  return deps.insert(rows, now);
}
