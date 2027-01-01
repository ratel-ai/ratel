import type { EvalTarget } from "../selection/select";
import type { AgentFacts } from "./agents";
import type {
  BeforeAfterDeps,
  Check,
  CheckStore,
  CommitFacts,
  EvalRuns,
  VersionFacts,
} from "./check";

/** In-memory stand-ins of the before/after's ports, for tests. */

export function fakeCheckStore(clock: () => Date): CheckStore & { all: Check[] } {
  const all: Check[] = [];
  let n = 0;
  const unfinished = (check: Check) => check.state === "waiting_image" || check.state === "running";
  return {
    all,
    async open(key, waitUntil) {
      const found = all.find(
        (one) =>
          one.projectId === key.projectId &&
          one.repositoryId === key.repositoryId &&
          one.pullRequest === key.pullRequest &&
          one.headSha === key.headSha,
      );
      if (found) return { ...found };
      n += 1;
      const check: Check = {
        ...key,
        id: `check-${n}`,
        state: "waiting_image",
        reason: null,
        selection: null,
        beforeVersionId: null,
        afterVersionId: null,
        runs: [],
        commentId: null,
        waitUntil,
        createdAt: new Date(clock().getTime() + n),
      };
      all.push(check);
      return { ...check };
    },
    async get(id) {
      const found = all.find((one) => one.id === id);
      return found ? { ...found } : null;
    },
    async claim(id, startBy) {
      const found = all.find((one) => one.id === id);
      if (found?.state !== "waiting_image") return false;
      Object.assign(found, { state: "running", waitUntil: startBy });
      return true;
    },
    async update(id, patch) {
      const found = all.find((one) => one.id === id);
      if (found) Object.assign(found, patch);
    },
    async supersede(check) {
      const samePr = all.filter(
        (one) =>
          one.id !== check.id &&
          one.projectId === check.projectId &&
          one.repositoryId === check.repositoryId &&
          one.pullRequest === check.pullRequest,
      );
      if (samePr.some((one) => one.createdAt > check.createdAt)) return "stale";
      for (const one of samePr) {
        if (one.createdAt < check.createdAt && one.state === "waiting_image") {
          Object.assign(one, {
            state: "skipped",
            reason: `a newer commit (${check.headSha.slice(0, 7)}) supersedes it`,
            waitUntil: null,
          });
        }
      }
      return "current";
    },
    async renewWait(commit, waitUntil) {
      const renewed = all.filter(
        (one) =>
          one.projectId === commit.projectId &&
          one.repositoryId === commit.repositoryId &&
          one.headSha === commit.sha &&
          (one.state === "waiting_image" ||
            (one.state === "timed_out" &&
              !all.some(
                (other) =>
                  other.projectId === one.projectId &&
                  other.repositoryId === one.repositoryId &&
                  other.pullRequest === one.pullRequest &&
                  other.createdAt > one.createdAt,
              ))),
      );
      for (const one of renewed) Object.assign(one, { state: "waiting_image", waitUntil });
      return renewed.map((one) => ({ ...one }));
    },
    async timeOut(id, now, reason) {
      const found = all.find((one) => one.id === id);
      if (found?.state !== "waiting_image" || !found.waitUntil || found.waitUntil > now) {
        return false;
      }
      Object.assign(found, { state: "timed_out", reason, waitUntil: null });
      return true;
    },
    async active(limit) {
      return all.filter(unfinished).slice(0, limit);
    },
    async ofPullRequest(projectId, repositoryId, pullRequest) {
      return all
        .filter(
          (one) =>
            one.projectId === projectId &&
            one.repositoryId === repositoryId &&
            one.pullRequest === pullRequest,
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((one) => ({ ...one }));
    },
    async recent(projectId, limit) {
      return all
        .filter((one) => one.projectId === projectId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit);
    },
  };
}

export type FakeRuns = EvalRuns & {
  started: Array<{ evalIds: readonly string[]; versionId: string }>;
  states: Map<string, "running" | "completed">;
  /** Finished runs to reuse, by `${evalId}@${versionId}`. */
  finishedRuns: Map<string, string>;
};

export function fakeRuns(): FakeRuns {
  const started: FakeRuns["started"] = [];
  const states = new Map<string, "running" | "completed">();
  const finishedRuns = new Map<string, string>();
  return {
    started,
    states,
    finishedRuns,
    async finished(_projectId, evalId, versionId) {
      return finishedRuns.get(`${evalId}@${versionId}`) ?? null;
    },
    async start(_projectId, evalIds, versionId) {
      started.push({ evalIds, versionId });
      return evalIds.map((evalId) => {
        const id = `exp-${evalId}@${versionId}`;
        states.set(id, "running");
        return { evalId, experimentId: id, error: null };
      });
    },
    async state(_projectId, experimentId) {
      return states.get(experimentId) ?? null;
    },
  };
}

export type FakeWorld = {
  /** `versionIds`: each version of the commit, the newest first; `sandboxVersionId` when absent. */
  commits: Map<string, CommitFacts & { branch?: string; versionIds?: string[] }>;
  versions: Map<string, VersionFacts>;
  evals: EvalTarget[];
  /** The repository's code agents; none when absent. */
  agents?: AgentFacts[];
};

/** Deps over a fake world: commits by sha, versions by id, the project's evals and agents. */
export function fakeDeps(
  world: FakeWorld,
  over: Partial<BeforeAfterDeps> = {},
): BeforeAfterDeps & { checks: ReturnType<typeof fakeCheckStore>; runs: FakeRuns } {
  const now = () => new Date("2026-11-30T10:00:00Z");
  return {
    link: async () => ({
      fullName: "acme/agents",
      installationId: 77,
      defaultBranch: "main",
      configPath: "ratel.yaml",
    }),
    app: null,
    checks: fakeCheckStore(now),
    commits: {
      find: async (_p, _r, sha) => world.commits.get(sha) ?? null,
      versionsAt: async (_p, _r, sha) => {
        const commit = world.commits.get(sha);
        return commit?.versionIds ?? (commit?.sandboxVersionId ? [commit.sandboxVersionId] : []);
      },
      readyVersionAt: async (_p, _r, sha, sandbox) => {
        const version = world.versions.get(world.commits.get(sha)?.sandboxVersionId ?? "");
        return version?.status === "ready" && version.sandbox === sandbox ? version.id : null;
      },
      newestReadyOnBranch: async (_p, _r, branch, sandbox) => {
        for (const commit of [...world.commits.values()].reverse()) {
          const version = commit.sandboxVersionId
            ? world.versions.get(commit.sandboxVersionId)
            : null;
          if (
            commit.branch === branch &&
            version?.status === "ready" &&
            version.sandbox === sandbox
          ) {
            return version.id;
          }
        }
        return null;
      },
    },
    versions: { get: async (_p, id) => world.versions.get(id) ?? null },
    evals: { targets: async () => world.evals },
    agents: async () => world.agents ?? [],
    classify: async () => null,
    runs: fakeRuns(),
    now,
    ...(over as object),
  } as BeforeAfterDeps & { checks: ReturnType<typeof fakeCheckStore>; runs: FakeRuns };
}

/** A unified diff that changes the given files. */
export function diffOf(...paths: string[]): string {
  return paths
    .map((path) =>
      [
        `diff --git a/${path} b/${path}`,
        `--- a/${path}`,
        `+++ b/${path}`,
        "@@ -1 +1 @@",
        "-old",
        "+new",
      ].join("\n"),
    )
    .join("\n");
}
