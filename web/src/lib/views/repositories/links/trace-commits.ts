import { type DeploymentCandidate, inferCommit, type PushCandidate } from "./infer-commit";
import {
  matchReleaseTag,
  type ReleaseTagMatch,
  type RepositoryTag,
  versionOf,
} from "./release-tags";
import type { TraceCommitRow } from "./schema";

/**
 * Records the commit of each new trace, for the projects with `githubRepositories` on that link a
 * repository. The drain runs it each minute, strongest signal first:
 * 1. `attribute`: a span carries `vcs.ref.head.revision` (on the span or its resource).
 * 2. `release_tag`: a span carries `service.version`, and a tag of a linked repository names that
 *    version (`release-tags.ts`). A `service.version` that is a sha the repository has gives that
 *    commit, source `attribute` at 0.95.
 * 3. `deployment`, else `inferred`: the trace has no usable `service.version`, its agent key is
 *    linked to a code agent, and the GitHub events of its repository before the trace give the
 *    newest successful deployment (`deployment`) or, else, the newest push to the default branch
 *    (`inferred`, a guess from the time) (`infer-commit.ts`). A trace whose version no tag names stays without a commit: a guess
 *    would hide that the version is unknown.
 * A stronger source replaces a weaker one (attribute > release_tag > deployment > inferred); nothing replaces a
 * `manual` one.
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

/** A trace with `service.version` and no commit (or a weaker one than a release tag). */
export type VersionedTrace = {
  traceId: string;
  /** The `service.version` of its root span first: a release or a sha (`USABLE_VERSION_SQL`). */
  version: string;
  /** Its `service.name` and `service.namespace`, which pick a monorepo's prefixed tag. */
  services: string[];
  /** The trace's agent keys. */
  agents: string[];
};

/** A linked repository the App can read, with the agent keys of its linked code agents. */
export type LinkedRepository = {
  repositoryId: number;
  installationId: number;
  fullName: string;
  agentKeys: string[];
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
   * The traces written since `since` whose agent key is linked to a code agent, that have no
   * recorded commit and no usable `service.version`, at most `limit`.
   */
  unattributedTraces(projectId: string, since: Date, limit: number): Promise<UnattributedTrace[]>;
  /**
   * The traces written since `since` with a usable `service.version` and no commit, or an
   * inferred one, at most `limit`, newest first.
   */
  versionedTraces(projectId: string, since: Date, limit: number): Promise<VersionedTrace[]>;
  /** The project's linked repositories that have an installation of the App. */
  linkedRepositories(projectId: string): Promise<LinkedRepository[]>;
  /** A repository's tags (cached: `cachedTags`). A failed read gives none. */
  tags(repository: LinkedRepository): Promise<RepositoryTag[]>;
  /** The full sha of a commit of the repository, or null (cached). A failed read gives null. */
  commit(repository: LinkedRepository, sha: string): Promise<string | null>;
  /** A repository's successful deployments and pushes to its default branch, up to `until`. */
  commitEvents(projectId: string, repositoryId: number, until: Date): Promise<CommitEvents>;
  /** The linked repository a commit belongs to, or null when Ratel does not know it. */
  repositoryOf(projectId: string, sha: string): Promise<number | null>;
  /**
   * Writes each row unless the trace has a commit already. A stronger source replaces a weaker
   * one (attribute > release_tag > deployment > inferred); nothing replaces a `manual` row.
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
): Promise<{ projects: number; recorded: number; tagged: number; inferred: number }> {
  const now = deps.now();
  const since = new Date(now.getTime() - TRACE_COMMIT_LOOKBACK_MS);
  let projects = 0;
  let recorded = 0;
  let tagged = 0;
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
        ref: null,
      });
    }
    recorded += await deps.insert(rows, now);
    tagged += await tagTraceCommits(projectId, since, now, deps);
    inferred += await inferTraceCommits(projectId, since, now, deps);
  }
  return { projects, recorded, tagged, inferred };
}

/** Gives the traces with `service.version` the commit of their release tag (decision RAT-2203). */
async function tagTraceCommits(
  projectId: string,
  since: Date,
  now: Date,
  deps: TraceCommitDeps,
): Promise<number> {
  const traces = await deps.versionedTraces(projectId, since, TRACE_COMMIT_BATCH);
  if (traces.length === 0) return 0;
  const repositories = await deps.linkedRepositories(projectId);
  if (repositories.length === 0) return 0;
  // Each repository's tags are read once per run, and only when a trace needs them.
  const tags = new Map<number, Promise<RepositoryTag[]>>();
  const tagsOf = (repository: LinkedRepository) => {
    if (!tags.has(repository.repositoryId)) {
      tags.set(repository.repositoryId, deps.tags(repository));
    }
    return tags.get(repository.repositoryId) as Promise<RepositoryTag[]>;
  };
  const rows: Omit<TraceCommitRow, "decidedAt">[] = [];
  for (const trace of traces) {
    const candidates = candidateRepositories(trace, repositories);
    const sha = versionOf(trace.version) ? null : commitSha(trace.version);
    if (sha) {
      const match = await versionShaCommit(sha, candidates, deps.commit);
      if (!match) continue;
      rows.push({
        projectId,
        traceId: trace.traceId,
        sha: match.sha,
        source: "attribute",
        confidence: VERSION_SHA_CONFIDENCE,
        repositoryId: match.repositoryId,
        ref: "service.version",
      });
      continue;
    }
    const match = await releaseTagCommit(trace, candidates, tagsOf);
    if (!match) continue;
    rows.push({
      projectId,
      traceId: trace.traceId,
      sha: match.sha,
      source: "release_tag",
      confidence: match.confidence,
      repositoryId: match.repositoryId,
      ref: match.tag,
    });
  }
  return deps.insert(rows, now);
}

/**
 * The repositories a trace's version may come from: those of the code agents its agent keys are
 * linked to, else every linked repository.
 */
export function candidateRepositories(
  trace: Pick<VersionedTrace, "agents">,
  repositories: readonly LinkedRepository[],
): LinkedRepository[] {
  const agents = new Set(trace.agents);
  const own = repositories.filter((repository) =>
    repository.agentKeys.some((agentKey) => agents.has(agentKey)),
  );
  return own.length > 0 ? own : [...repositories];
}

/** A `service.version` that is a sha of the repository: sent by the customer, not quite the VCS key. */
const VERSION_SHA_CONFIDENCE = 0.95;

/** The commit a sha names in one of `repositories`; null when none has it, or two disagree. */
async function versionShaCommit(
  sha: string,
  repositories: readonly LinkedRepository[],
  commitOf: (repository: LinkedRepository, sha: string) => Promise<string | null>,
): Promise<{ sha: string; repositoryId: number } | null> {
  const found: Array<{ sha: string; repositoryId: number }> = [];
  for (const repository of repositories) {
    const full = await commitOf(repository, sha);
    if (full) found.push({ sha: full, repositoryId: repository.repositoryId });
  }
  return new Set(found.map((match) => match.sha)).size === 1 ? found[0] : null;
}

/**
 * The best tag for the trace's version across `repositories`. Two repositories that match as well
 * on two commits: no match, as two tags of one repository.
 */
async function releaseTagCommit(
  trace: VersionedTrace,
  repositories: readonly LinkedRepository[],
  tagsOf: (repository: LinkedRepository) => Promise<RepositoryTag[]>,
): Promise<(ReleaseTagMatch & { repositoryId: number }) | null> {
  const matches: Array<ReleaseTagMatch & { repositoryId: number }> = [];
  for (const repository of repositories) {
    const match = matchReleaseTag(trace.version, trace.services, await tagsOf(repository));
    if (match) matches.push({ ...match, repositoryId: repository.repositoryId });
  }
  if (matches.length === 0) return null;
  const best = Math.max(...matches.map((match) => match.confidence));
  const top = matches.filter((match) => match.confidence === best);
  return new Set(top.map((match) => match.sha)).size === 1 ? top[0] : null;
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
      source: commit.from === "deployment" ? "deployment" : "inferred",
      confidence: commit.confidence,
      repositoryId: trace.repositoryId,
      ref: null,
    });
  }
  return deps.insert(rows, now);
}
