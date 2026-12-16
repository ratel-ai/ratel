import type { BuildStore, SandboxBuild, TraceSource } from "./build-ports";
import type { BuildNotify } from "./domain/notify";
import { firstState } from "./domain/state";

export type RequestBuildInput = {
  projectId: string;
  codeAgentId: string;
  commitSha: string;
  /** `push`, `pull_request`, `manual` or `traces`. */
  trigger: string;
  pullRequest?: number | null;
  /** The branch and the pull request title of the change, from its GitHub event. */
  branch?: string | null;
  pullRequestTitle?: string | null;
  /** Who hears of the end of the build in Slack. */
  notify?: BuildNotify | null;
  /** The Ratel user who asks (null or absent: an API key or Ratel itself). */
  by?: string | null;
};

export type RequestBuildDeps = {
  builds: Pick<BuildStore, "create" | "pendingFor" | "retarget" | "setNotify">;
  agentKeyOf(projectId: string, codeAgentId: string): Promise<string | null>;
  traces: Pick<TraceSource, "count">;
  queue(projectId: string, buildId: string): Promise<void>;
  /**
   * The `sandboxVersionSource` switch: off (or absent), the build keeps no branch or title, as
   * before the switch.
   */
  versionSource?(projectId: string): Promise<boolean>;
};

/**
 * Asks for a build of a code agent's simulated sandbox at a commit. With fewer than 20 traces of
 * its linked agent key (or no key), the build waits (`waiting_for_traces`) and no job starts: the
 * drain step queues it when the traces arrive. Otherwise the build is queued with its job. A build
 * of the same code agent (and the same pull request) that still waits takes the newer commit in
 * place of a second build, and the new `notify` when one is given.
 */
export async function requestBuild(
  input: RequestBuildInput,
  deps: RequestBuildDeps,
): Promise<SandboxBuild> {
  const pending = await deps.builds.pendingFor(input.codeAgentId, input.pullRequest ?? null);
  if (pending && (await deps.builds.retarget(pending.id, input.commitSha, input.trigger))) {
    // A teammate's DM choice on the waiting build stays: only they change it.
    const set =
      !!input.notify &&
      (await deps.builds.setNotify(input.projectId, pending.id, input.notify, input.by ?? null));
    const notify = set ? (input.notify ?? null) : pending.notify;
    return { ...pending, commitSha: input.commitSha, trigger: input.trigger, notify };
  }
  const key = await deps.agentKeyOf(input.projectId, input.codeAgentId);
  const count = key ? await deps.traces.count(input.projectId, key) : 0;
  const state = firstState(count);
  const source = (await deps.versionSource?.(input.projectId)) ?? false;
  const build = await deps.builds.create({
    projectId: input.projectId,
    codeAgentId: input.codeAgentId,
    commitSha: input.commitSha,
    trigger: input.trigger,
    pullRequest: input.pullRequest ?? null,
    branch: source ? (input.branch ?? null) : null,
    pullRequestTitle: source ? (input.pullRequestTitle ?? null) : null,
    state,
    reason: null,
    notify: input.notify ?? null,
  });
  if (state === "queued") await deps.queue(input.projectId, build.id);
  return build;
}
