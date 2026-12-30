import { z } from "zod";
import { type BuildReason, REASON_TEXT } from "../builder/domain/state";
import type { GitHubApp } from "../github/port";
import {
  type ChangeClassifier,
  selectEvalsWithModel,
  selectForCommit,
} from "../selection/classify";
import { type DiffFile, parseUnifiedDiff } from "../selection/diff";
import { type EvalTarget, everyEval, type Selection } from "../selection/select";
import { type AgentChange, type AgentFacts, changedAgents } from "./agents";

/**
 * The before/after of a pull request (RTL-413): the `repository_before_after` job turns one head
 * commit of a same-repository pull request into one eval run per selected eval on the version
 * before the change and one on the version after it. The pull request's comment (RP-501) shows
 * the result. Fork pull requests never get here (`handlers/before-after.ts`).
 *
 * The steps, for a check that still waits:
 * 1. the change: the diff that `ratel push --ci` sent with the head commit, else GitHub's
 *    comparison of the base and the head (paths only);
 * 2. the agents it changes (`agents.ts`, RAT-2216) and the evals it touches (`selectForCommit`);
 *    `none` ends the check as `skipped`. `post.ts` says which
 *    checks get a PR comment;
 *    With a version, only the evals of its sandbox and the evals with no sandbox count;
 * 3. the after version: the version of the head commit. Without a ready one the check waits
 *    (`waiting_image`) until `wait_until` (decision image-wait); a push of that commit renews the
 *    wait and queues the job again, also when the check is `timed_out` and still the newest one of
 *    its pull request; the drain step times it out;
 *    With `Build on Ratel`, the check waits for the build of each agent that the change touches;
 * 4. the before version, of the same sandbox: the version of the base commit, else the newest
 *    ready version of the default branch;
 * 5. the runs: the same evals, with their own rows and params, on each version. A finished run
 *    of an eval on the before version is reused.
 * A newer head commit of the same pull request supersedes the check that still waits (`skipped`). A
 * check that runs goes on to its end.
 */

export const CHECK_STATES = [
  "waiting_image",
  "running",
  "done",
  "skipped",
  "timed_out",
  "failed",
] as const;
export type CheckState = (typeof CHECK_STATES)[number];

/** The states a check leaves no more. */
export const FINAL_STATES: readonly CheckState[] = ["done", "skipped", "timed_out", "failed"];

/** How long a check waits for the image of its head commit (decision image-wait). */
export const IMAGE_WAIT_MS = 30 * 60_000;
/**
 * How long a check of a `Build on Ratel` agent waits while the source build of its head commit is
 * open: the 20 minutes of the build and the slack of its backstop. The build's end queues it again.
 */
export const SOURCE_BUILD_WAIT_MS = 35 * 60_000;
/**
 * How long a claimed check may run with no runs: the job starts them right after the claim. Past
 * it, the drain step fails the check (a worker died, or the start threw before the update).
 */
export const RUN_START_GRACE_MS = 5 * 60_000;

/** One selected eval: its run on each version, or why it has none. */
export type CheckRun = {
  evalId: string;
  eval: string;
  before: string | null;
  after: string | null;
  /** The before run is one that an earlier check already ran. */
  reused: boolean;
  /** Why a run did not start. */
  error: string | null;
};

/**
 * The selection of a check, with what it read: the diff `ratel push --ci` sent, GitHub's
 * comparison, or nothing (every eval). One made from nothing is made again once a diff arrives.
 */
export type CheckSelection = Selection & {
  from: "diff" | "github" | "unknown";
  /** It knew the tools of the head commit's ready version: one made before is made again. */
  withVersion?: boolean;
  /** The sandbox whose evals it holds; absent when the head commit had no version yet. */
  sandbox?: string;
  /** A source build of the same commit that failed: the evals of its agent did not run. */
  failedBuildId?: string;
  /** The agents the change changes; absent when the change is not known. */
  agents?: AgentChange[];
  /** Ratel found no agent at all in the repository. */
  noAgentFound?: true;
  /** An earlier selection of this check had evals: its comment can have named them. */
  evalsBefore?: true;
};

export type CheckKey = {
  projectId: string;
  repositoryId: number;
  pullRequest: number;
  headSha: string;
  baseSha: string;
};

export type Check = CheckKey & {
  id: string;
  state: CheckState;
  reason: string | null;
  selection: CheckSelection | null;
  beforeVersionId: string | null;
  afterVersionId: string | null;
  runs: CheckRun[];
  commentId: number | null;
  waitUntil: Date | null;
  /** The source build of the head commit it waits for (`Build on Ratel`), or null. */
  sourceBuildId?: string | null;
  createdAt: Date;
};

export type CheckPatch = Partial<
  Pick<
    Check,
    | "state"
    | "reason"
    | "selection"
    | "beforeVersionId"
    | "afterVersionId"
    | "runs"
    | "commentId"
    | "waitUntil"
    | "sourceBuildId"
  >
>;

export type CheckStore = {
  /** The check of this head commit, made `waiting_image` until `waitUntil` when it is new. */
  open(key: CheckKey, waitUntil: Date): Promise<Check>;
  get(id: string): Promise<Check | null>;
  /**
   * Moves a waiting check to `running`, with `startBy` as its `waitUntil`: the time its runs
   * must have started by. False when it no longer waits: another job took it.
   */
  claim(id: string, startBy: Date): Promise<boolean>;
  update(id: string, patch: CheckPatch): Promise<void>;
  /**
   * Skips the checks of the same pull request that wait and are older than this one. One that runs
   * goes on: its runs end it, and its comment when no newer check writes one. `stale` when a newer
   * check of the pull request exists: then this one is the one to skip.
   */
  supersede(check: Check): Promise<"current" | "stale">;
  /**
   * Gives the checks of this commit until `waitUntil`: the ones that wait for its image, and the
   * `timed_out` ones, which wait again, when no newer check of their pull request exists.
   */
  renewWait(
    commit: { projectId: string; repositoryId: number; sha: string },
    waitUntil: Date,
  ): Promise<Check[]>;
  /** Ends a check whose wait is over at `now`. False when it no longer waits, or waits longer. */
  timeOut(id: string, now: Date, reason: string): Promise<boolean>;
  /** The checks that wait or run, oldest first. */
  active(limit: number): Promise<Check[]>;
  /** The checks of a pull request, the newest first. */
  ofPullRequest(projectId: string, repositoryId: number, pullRequest: number): Promise<Check[]>;
  /** A project's checks, the newest first. */
  recent(projectId: string, limit: number): Promise<Check[]>;
};

/** What Ratel knows of a commit of a linked repository. */
export type CommitFacts = {
  sandboxVersionId: string | null;
  diff: string | null;
  diffTruncated: boolean;
};

export type VersionFacts = {
  id: string;
  /** The name of its sandbox. */
  sandbox: string;
  status: string;
  tools: string[];
};

/** One eval's run as it started, or why it did not. */
export type StartedRun = { evalId: string; experimentId: string | null; error: string | null };

export type EvalRuns = {
  /** A finished run of the eval on the version, the newest; null when it has none. */
  finished(projectId: string, evalId: string, versionId: string): Promise<string | null>;
  /** One run of each eval on the version, with the eval's own rows and params. */
  start(
    projectId: string,
    evalIds: readonly string[],
    versionId: string,
    name: string,
  ): Promise<StartedRun[]>;
  /** Where a run stands; null when it is gone. */
  state(projectId: string, experimentId: string): Promise<"running" | "completed" | null>;
};

export type CheckLink = {
  fullName: string;
  installationId: number | null;
  defaultBranch: string;
  configPath: string;
};

/**
 * How the image of a repository's commit comes: `ci` (`ratel push --ci`), or `ratel_build` with the
 * source build of that commit that decides (null: no build, the change touches no agent's folder). A
 * change can touch more than one agent: a build that still runs comes first, then a failed one.
 */
export type SourceBuildFacts =
  | { mode: "ci" }
  | {
      mode: "ratel_build";
      build: { id: string; state: string; reason: BuildReason | null } | null;
    };

export type BeforeAfterDeps = {
  link(projectId: string, repositoryId: number): Promise<CheckLink | null>;
  app: GitHubApp | null;
  checks: CheckStore;
  commits: {
    find(projectId: string, repositoryId: number, sha: string): Promise<CommitFacts | null>;
    /** Each version of a commit, of any sandbox and status, the newest first. */
    versionsAt(projectId: string, repositoryId: number, sha: string): Promise<string[]>;
    /** The ready version that the sandbox has of a commit. */
    readyVersionAt(
      projectId: string,
      repositoryId: number,
      sha: string,
      sandbox: string,
    ): Promise<string | null>;
    /** The ready version that the sandbox has of the newest commit of the branch with one. */
    newestReadyOnBranch(
      projectId: string,
      repositoryId: number,
      branch: string,
      sandbox: string,
    ): Promise<string | null>;
  };
  versions: { get(projectId: string, versionId: string): Promise<VersionFacts | null> };
  evals: { targets(projectId: string): Promise<EvalTarget[]> };
  /** The code agents of the repository, as their last detection saw them. */
  agents?(projectId: string, repositoryId: number): Promise<AgentFacts[]>;
  /** The classifier of the project's changes (its organization's decision vendor), or null for none. */
  classify(projectId: string): Promise<ChangeClassifier | null>;
  runs: EvalRuns;
  /** Writes the PR comment of the check. A failure never fails the job. */
  post?(checkId: string): Promise<unknown>;
  /** How the image of the head commit comes. Without it, every repository is `ci`. */
  sourceBuild?(projectId: string, repositoryId: number, sha: string): Promise<SourceBuildFacts>;
  now(): Date;
};

export type BeforeAfterPayload = Omit<CheckKey, "projectId">;

const sha = z.string().regex(/^[0-9a-f]{40}$/);
export const beforeAfterPayloadSchema = z.object({
  repositoryId: z.number().int().positive(),
  pullRequest: z.number().int().positive(),
  headSha: sha,
  baseSha: sha,
});

export type BeforeAfterResult =
  | { skipped: string }
  | { checkId: string; state: CheckState; reason: string | null };

/** The `repository_before_after` job, then the PR comment of the check it moved. */
export async function runBeforeAfter(
  projectId: string,
  payload: unknown,
  deps: BeforeAfterDeps,
): Promise<BeforeAfterResult> {
  const result = await advance(projectId, payload, deps);
  if ("checkId" in result && deps.post) await deps.post(result.checkId).catch(() => undefined);
  return result;
}

async function advance(
  projectId: string,
  payload: unknown,
  deps: BeforeAfterDeps,
): Promise<BeforeAfterResult> {
  const parsed = beforeAfterPayloadSchema.safeParse(payload);
  if (!parsed.success) throw new Error("repository_before_after: unreadable payload");
  const key: CheckKey = { projectId, ...parsed.data };
  const link = await deps.link(projectId, key.repositoryId);
  if (!link) return { skipped: "repository not linked" };

  const now = deps.now();
  const check = await deps.checks.open(key, new Date(now.getTime() + IMAGE_WAIT_MS));
  if (check.state !== "waiting_image") return { skipped: `the check is ${check.state}` };
  if ((await deps.checks.supersede(check)) === "stale") {
    return end(deps, check, "skipped", "a newer commit of the pull request supersedes it");
  }

  const head = await deps.commits.find(projectId, key.repositoryId, key.headSha);
  const targets = await deps.evals.targets(projectId);
  const chosen = await chooseVersion(check, link, head, targets, deps);
  const { after } = chosen;
  const source = deps.sourceBuild
    ? await deps.sourceBuild(projectId, key.repositoryId, key.headSha)
    : ({ mode: "ci" } as const);
  // One that still runs, of any agent that the change touches: `sourceBuildFacts` gives it first.
  const building =
    source.mode === "ratel_build" && source.build && isOpen(source.build) ? source.build : null;
  const failed =
    source.mode === "ratel_build" && source.build?.state === "failed" ? source.build : null;
  const { failedBuildId: _, ...read } = chosen.selection;
  // `commentId` cannot say that the comment named them: it is stored after the write to GitHub ends.
  const hadEvals = (check.selection?.evals ?? []).length > 0;
  const selection: CheckSelection = {
    ...read,
    ...(failed ? { failedBuildId: failed.id } : {}),
    ...(hadEvals || check.selection?.evalsBefore ? { evalsBefore: true } : {}),
  };
  if (selection.mode === "none") {
    // Until each image is ready, an image for another sandbox with evals can still come.
    const otherCanCome =
      after !== null &&
      (building !== null || COMING.includes(after.status)) &&
      targets.some((one) => !runsOn(one, after.sandbox));
    if (!otherCanCome) {
      // The evals that the change touches can be the ones of the agent whose build failed.
      const other = after !== null && targets.some((one) => !runsOn(one, after.sandbox));
      if (failed && other) return failedBuild(deps, check, failed, selection);
      return end(deps, check, "skipped", selection.reason, selection);
    }
  }

  if (building) {
    const reason = `Ratel builds the image of ${short(key.headSha)}`;
    await deps.checks.update(check.id, {
      reason,
      selection,
      sourceBuildId: building.id,
      waitUntil: new Date(now.getTime() + SOURCE_BUILD_WAIT_MS),
    });
    return { checkId: check.id, state: "waiting_image", reason };
  }
  if (source.mode === "ratel_build" && after?.status !== "ready") {
    const build = source.build;
    if (!build) {
      const reason = `Ratel has no build of ${short(key.headSha)}`;
      return end(deps, check, "skipped", reason, selection);
    }
    if (failed) return failedBuild(deps, check, failed, selection);
  }

  if (after?.status === "failed") {
    const reason = `the version of ${short(key.headSha)} failed to build`;
    return end(deps, check, "failed", reason, selection);
  }
  if (after?.status !== "ready") {
    const coming = after !== null && COMING.includes(after.status);
    const reason = (coming ? preparingReason : waitingReason)(short(key.headSha));
    await deps.checks.update(check.id, { reason, selection });
    return { checkId: check.id, state: "waiting_image", reason };
  }

  const before = await beforeVersion(key, link, after, deps);
  if (!before) {
    const reason = `no ready version of the sandbox ${after.sandbox} at ${short(key.baseSha)} or on ${link.defaultBranch}`;
    return end(deps, check, "failed", reason, selection);
  }

  const startBy = new Date(now.getTime() + RUN_START_GRACE_MS);
  if (!(await deps.checks.claim(check.id, startBy))) {
    return { skipped: "another job started the check" };
  }
  try {
    const runs = await startRuns(key, selection, before, after.id, deps);
    const started = runs.some((run) => run.before && run.after);
    const state: CheckState = started ? "running" : "failed";
    const reason = started ? null : (runs.find((run) => run.error)?.error ?? "no run started");
    await deps.checks.update(check.id, {
      state,
      reason,
      selection,
      beforeVersionId: before,
      afterVersionId: after.id,
      runs,
      waitUntil: null,
    });
    return { checkId: check.id, state, reason };
  } catch (error) {
    // A check left `running` with no runs would end `done` with "unchanged". The kind only: a
    // message can echo a request.
    const reason = `the runs did not start (${error instanceof Error ? error.name : "unknown"})`;
    return end(deps, check, "failed", reason, selection);
  }
}

async function end(
  deps: BeforeAfterDeps,
  check: Check,
  state: CheckState,
  reason: string,
  selection?: CheckSelection,
  extra: Pick<CheckPatch, "sourceBuildId"> = {},
): Promise<BeforeAfterResult> {
  await deps.checks.update(check.id, {
    state,
    reason,
    waitUntil: null,
    ...(selection ? { selection } : {}),
    ...extra,
  });
  return { checkId: check.id, state, reason };
}

/** Ends the check with the reason of a source build that failed. */
function failedBuild(
  deps: BeforeAfterDeps,
  check: Check,
  build: { id: string; reason: BuildReason | null },
  selection: CheckSelection,
) {
  const reason = REASON_TEXT[build.reason ?? "error"];
  return end(deps, check, "failed", reason, selection, { sourceBuildId: build.id });
}

/**
 * The version after, with the evals that run on it. A commit can have images for more than one
 * sandbox: the newest one with evals that the change touches, so no other image hides it.
 */
async function chooseVersion(
  check: Check,
  link: CheckLink,
  head: CommitFacts | null,
  targets: readonly EvalTarget[],
  deps: BeforeAfterDeps,
): Promise<{ after: VersionFacts | null; selection: CheckSelection }> {
  const known = head !== null && (head.diff !== null || head.diffTruncated);
  const versions = head ? await versionsOfHead(check, deps) : [];
  const newestOfEach = versions.filter(
    (one, index) => versions.findIndex(({ sandbox }) => sandbox === one.sandbox) === index,
  );
  const withEvals = newestOfEach.filter(({ sandbox }) =>
    targets.some((one) => runsOn(one, sandbox)),
  );
  const candidates = withEvals.length > 0 ? withEvals : [versions[0] ?? null];
  const read = async (after: VersionFacts | null) => {
    // The tools the head version declares count too, so a changed tool no eval uses is named.
    const tools = after?.status === "ready" ? after.tools : null;
    const sandbox = after?.sandbox ?? null;
    const selection =
      check.selection &&
      (check.selection.from !== "unknown" || !known) &&
      (tools === null || check.selection.withVersion) &&
      (sandbox === null || check.selection.sandbox === sandbox)
        ? check.selection
        : await select(targets, check, link, head, { tools, sandbox }, deps);
    return { after, selection };
  };
  const first = await read(candidates[0]);
  if (first.selection.mode !== "none") return first;
  for (const other of candidates.slice(1)) {
    const next = await read(other);
    if (next.selection.mode !== "none") return next;
  }
  return first;
}

/**
 * The evals the change touches, from the pushed diff or GitHub's comparison, and the agents it
 * changes. For the agents, a diff too large to push is read from GitHub's comparison.
 */
async function select(
  targets: readonly EvalTarget[],
  key: CheckKey,
  link: CheckLink,
  head: CommitFacts | null,
  version: { tools: readonly string[] | null; sandbox: string | null },
  deps: BeforeAfterDeps,
): Promise<CheckSelection> {
  const { sandbox } = version;
  const evals = targets.filter((one) => sandbox === null || runsOn(one, sandbox));
  const selection = await selectAmong(evals, key, link, head, version.tools, deps);
  if (sandbox === null) return selection;
  if (evals.length > 0) return { ...selection, sandbox };
  const reason = `No eval runs: no eval uses the sandbox ${sandbox}.`;
  return { ...selection, sandbox, mode: "none", reason };
}

async function selectAmong(
  evals: EvalTarget[],
  key: CheckKey,
  link: CheckLink,
  head: CommitFacts | null,
  versionTools: readonly string[] | null,
  deps: BeforeAfterDeps,
): Promise<CheckSelection> {
  const tools = [...new Set([...(versionTools ?? []), ...evals.flatMap((one) => one.tools)])];
  const rest = { tools, evals, traces: [], root: folderOf(link.configPath) };
  const withVersion = versionTools !== null;
  if (head && (head.diff !== null || head.diffTruncated)) {
    const files =
      head.diff !== null ? parseUnifiedDiff(head.diff) : await changedFiles(key, link, deps.app);
    return {
      ...(await selectForCommit(head, rest, await deps.classify(key.projectId))),
      from: "diff",
      withVersion,
      ...(await agentsChanged(key, files, deps)),
    };
  }
  const files = await changedFiles(key, link, deps.app);
  if (!files) {
    return {
      ...everyEval(rest, ["the change is not known"]),
      from: "unknown",
      withVersion,
      ...(await agentsChanged(key, files, deps)),
    };
  }
  return {
    ...(await selectEvalsWithModel({ ...rest, diff: files }, await deps.classify(key.projectId))),
    from: "github",
    withVersion,
    ...(await agentsChanged(key, files, deps)),
  };
}

/** The agents the files change, when the files are known, and whether Ratel found an agent at all. */
async function agentsChanged(
  key: CheckKey,
  files: readonly DiffFile[] | null,
  deps: BeforeAfterDeps,
): Promise<Pick<CheckSelection, "agents" | "noAgentFound">> {
  const agents = (await deps.agents?.(key.projectId, key.repositoryId)) ?? [];
  return {
    ...(files ? { agents: changedAgents(files, agents) } : {}),
    ...(agents.length === 0 ? { noAgentFound: true } : {}),
  };
}

/**
 * The changed files from GitHub, with the lines of each patch GitHub gives (none for a large or
 * binary file); null when GitHub cannot say.
 */
async function changedFiles(
  key: CheckKey,
  link: CheckLink,
  app: GitHubApp | null,
): Promise<DiffFile[] | null> {
  if (!app || link.installationId === null) return null;
  const comparison = await app
    .compareCommits(
      { installationId: link.installationId, fullName: link.fullName },
      key.baseSha,
      key.headSha,
    )
    .catch(() => null);
  if (!comparison) return null;
  return comparison.files.map((file) => ({
    path: file.path,
    oldPath: file.previousPath ?? (file.status === "added" ? null : file.path),
    status:
      file.status === "removed"
        ? "deleted"
        : file.status === "added" || file.status === "renamed"
          ? file.status
          : "modified",
    binary: false,
    added: patchLines(file.patch, "+"),
    removed: patchLines(file.patch, "-"),
  }));
}

/** The added or removed lines of a unified patch, without their sign. */
function patchLines(patch: string | undefined, sign: "+" | "-"): string[] {
  if (!patch) return [];
  return patch
    .split("\n")
    .filter((line) => line.startsWith(sign) && !line.startsWith(`${sign.repeat(3)} `))
    .map((line) => line.slice(1));
}

/** Whether a source build still runs. */
const isOpen = ({ state }: { state: string }) => state !== "ready" && state !== "failed";

/** The states of a version whose image is not ready yet. */
const COMING = ["uploading", "uploaded", "preparing"];
/** An eval with no sandbox runs on each one. */
const runsOn = (target: EvalTarget, sandbox: string) =>
  !target.sandbox || target.sandbox === sandbox;

/** The versions of the head commit, the newest first. */
async function versionsOfHead(
  key: Pick<CheckKey, "projectId" | "repositoryId" | "headSha">,
  deps: Pick<BeforeAfterDeps, "commits" | "versions">,
): Promise<VersionFacts[]> {
  const ids = await deps.commits.versionsAt(key.projectId, key.repositoryId, key.headSha);
  const versions = await Promise.all(ids.map((id) => deps.versions.get(key.projectId, id)));
  return versions.filter((one) => one !== null);
}

/**
 * The version of the head commit that a waiting check needs, for the drain step: the newest one of
 * the sandbox that the check chose, else the newest one. While a source build still runs, its image
 * counts as `preparing`: the end of the build queues the check.
 */
export async function versionToWaitFor(
  check: Pick<Check, "projectId" | "repositoryId" | "headSha" | "selection">,
  deps: Pick<BeforeAfterDeps, "commits" | "versions" | "sourceBuild">,
): Promise<(Pick<VersionFacts, "status"> & { id?: string }) | null> {
  const source = await deps.sourceBuild?.(check.projectId, check.repositoryId, check.headSha);
  if (source?.mode === "ratel_build" && source.build && isOpen(source.build)) {
    return { status: "preparing" };
  }
  const versions = await versionsOfHead(check, deps);
  const chosen = versions.find(({ sandbox }) => sandbox === check.selection?.sandbox);
  return chosen ?? versions[0] ?? null;
}

/**
 * The base commit's ready version, else the newest ready version of the default branch. Both of the
 * sandbox of the after version.
 */
async function beforeVersion(
  key: CheckKey,
  link: CheckLink,
  after: VersionFacts,
  deps: BeforeAfterDeps,
): Promise<string | null> {
  const base = await deps.commits.readyVersionAt(
    key.projectId,
    key.repositoryId,
    key.baseSha,
    after.sandbox,
  );
  if (base && base !== after.id) return base;
  const newest = await deps.commits.newestReadyOnBranch(
    key.projectId,
    key.repositoryId,
    link.defaultBranch,
    after.sandbox,
  );
  return newest && newest !== after.id ? newest : null;
}

async function startRuns(
  key: CheckKey,
  selection: CheckSelection,
  before: string,
  after: string,
  deps: BeforeAfterDeps,
): Promise<CheckRun[]> {
  const name = `PR #${key.pullRequest} at ${short(key.headSha)}`;
  const runs: CheckRun[] = [];
  for (const selected of selection.evals) {
    const reused = await deps.runs.finished(key.projectId, selected.id, before);
    runs.push({
      evalId: selected.id,
      eval: selected.name,
      before: reused,
      after: null,
      reused: reused !== null,
      error: null,
    });
  }
  const toStart = runs.filter((run) => run.before === null).map((run) => run.evalId);
  const ids = runs.map((run) => run.evalId);
  const [befores, afters] = [
    toStart.length > 0
      ? await deps.runs.start(key.projectId, toStart, before, `${name} (before)`)
      : [],
    await deps.runs.start(key.projectId, ids, after, `${name} (after)`),
  ];
  for (const run of runs) {
    const b = befores.find((one) => one.evalId === run.evalId);
    const a = afters.find((one) => one.evalId === run.evalId);
    if (b) run.before = b.experimentId;
    run.after = a?.experimentId ?? null;
    run.error = b?.error ?? a?.error ?? null;
  }
  return runs;
}

const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

export const short = (sha: string) => sha.slice(0, 7);

export const waitingReason = (commit: string) => `waiting for the image of ${commit}`;

/** Why a check whose image arrives or arrived still waits: the push is done. */
export const preparingReason = (commit: string) => `Ratel prepares the image of ${commit}`;

/**
 * Why a check with no image timed out, in the words of the console, of MCP and of the PR comment.
 * A CI that sends images only for some files sends none for the other changes.
 */
export const noImageReason = (commit: string) =>
  `no image of ${commit} arrived in ${IMAGE_WAIT_MS / 60_000} minutes. This is normal when your CI sends images only for some files. The evals start if one arrives while this is the newest commit`;

/** Why a check whose image arrived timed out. */
export const notPreparedReason = (commit: string) =>
  `Ratel did not prepare the image of ${commit} in time. Push it again to start the evals`;

/** Why a check of a `Build on Ratel` agent timed out. */
export const noBuildReason = (commit: string) =>
  `the build on Ratel of ${commit} did not get ready in time, so Ratel ran nothing`;
