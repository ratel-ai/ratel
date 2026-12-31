import type {
  SandboxBuildAgent,
  SandboxBuildCase,
  SandboxBuilderPort,
  SandboxPushedVersion,
  SandboxToolNote,
} from "@/lib/contracts/sandbox-builder";
import type { UsageLimitsPort } from "@/lib/contracts/usage-limits";
import type { VersionOrigin } from "@/lib/views/sandboxes/domain/origin";
import type { SandboxProvider } from "@/lib/views/sandboxes/ports/sandbox-provider";
import type { DailySpend } from "../budget/daily-spend";
import type { SourceDrainDeps } from "../source-build/drain";
import type { BuildNotify, NotifyError } from "./domain/notify";
import type { BuildKind, BuildPhase, BuildReason, BuildState, ReplayCase } from "./domain/state";

/** One row of `sandbox_builds`. */
export type SandboxBuild = {
  id: string;
  projectId: string;
  codeAgentId: string;
  commitSha: string;
  /** `simulated` when not set. */
  kind?: BuildKind;
  trigger: string;
  pullRequest: number | null;
  /** The branch and the pull request title of a source build's change. Null for another trigger. */
  branch?: string | null;
  pullRequestTitle?: string | null;
  state: BuildState;
  phase: BuildPhase | null;
  reason: BuildReason | null;
  spendUsd: number;
  log: string | null;
  faithfulness: number | null;
  toolNotes: SandboxToolNote[] | null;
  replay: ReplayCase[] | null;
  buildKeyId: string | null;
  sandboxVersionId: string | null;
  notify: BuildNotify | null;
  notifiedAt: Date | null;
  notifyError: NotifyError | null;
  createdAt: Date;
  startedAt: Date | null;
  phaseAt: Date | null;
  finishedAt: Date | null;
};

export type BuildPatch = Partial<
  Pick<
    SandboxBuild,
    | "phase"
    | "reason"
    | "spendUsd"
    | "log"
    | "faithfulness"
    | "toolNotes"
    | "replay"
    | "buildKeyId"
    | "sandboxVersionId"
    | "phaseAt"
  >
>;

export type NewBuild = Pick<
  SandboxBuild,
  "projectId" | "codeAgentId" | "commitSha" | "trigger" | "pullRequest" | "state" | "reason"
> &
  Partial<Pick<SandboxBuild, "branch" | "pullRequestTitle">> & {
    notify?: BuildNotify | null;
    kind?: BuildKind;
  };

export interface BuildStore {
  create(build: NewBuild): Promise<SandboxBuild>;
  get(buildId: string): Promise<SandboxBuild | null>;
  /** Moves a build from one of `from` to `to` with the patch; false when it is in no state of `from`. */
  move(
    buildId: string,
    from: readonly BuildState[],
    to: BuildState,
    patch?: BuildPatch,
    at?: Date,
  ): Promise<boolean>;
  /** Changes the fields of a build that is still `building`; false when it is no longer. */
  patch(buildId: string, patch: BuildPatch): Promise<boolean>;
  /**
   * Moves a `queued` build to `building` (phase `builder`) in one statement, only when no other
   * build of its code agent is `building`. False otherwise.
   */
  claim(buildId: string, at: Date): Promise<boolean>;
  /**
   * Takes the replay of a `building` build in one statement: phase `replay` from `at`, with no run
   * recorded. True for a build in phase `image`, and for a build whose replay was taken before
   * `stoppedBefore` and has no run recorded (the drain run that took it stopped). False otherwise.
   */
  claimReplay(buildId: string, at: Date, stoppedBefore: Date): Promise<boolean>;
  /**
   * Records the replay runs of the build whose replay was taken at `claimedAt`. False when another
   * drain run took the replay since, or the runs are recorded: nothing is written then.
   */
  recordReplay(buildId: string, claimedAt: Date, replay: ReplayCase[]): Promise<boolean>;
  /** Keeps when a `queued` build was last queued. */
  mark(buildId: string, patch: Pick<BuildPatch, "phaseAt">): Promise<void>;
  /** The builds the drain step moves: `building` first, then `queued`, then `waiting_for_traces`. */
  open(limit: number): Promise<SandboxBuild[]>;
  /** The build of a code agent that still waits (`waiting_for_traces` or `queued`) for one pull request (null: not a pull request). */
  pendingFor(codeAgentId: string, pullRequest: number | null): Promise<SandboxBuild | null>;
  /** Points a waiting build at a newer commit. False when it no longer waits. */
  retarget(buildId: string, commitSha: string, trigger: string): Promise<boolean>;
  /** Whether another build of the code agent is `building`. */
  runningFor(codeAgentId: string, exceptBuildId: string): Promise<boolean>;
  /** The newest builds of a project, newest first. */
  recent(projectId: string, limit: number): Promise<SandboxBuild[]>;
  /** The ended builds (`ready`, `failed`) with a `notify` whose end message is not sent yet. */
  toNotify(limit: number): Promise<SandboxBuild[]>;
  /** Takes the end message of a build: false when it was taken already (it is sent one time). */
  claimNotify(buildId: string, at: Date): Promise<boolean>;
  /** Keeps why the end message of a build was not sent. */
  notifyFailed(buildId: string, reason: NotifyError): Promise<void>;
  /**
   * Sets who hears of the end of a build of this project, for the Ratel user `by` (null: an API
   * key). False when there is no such build, its end message is already sent, or it holds the DM
   * choice of another person: only that person changes or clears it.
   */
  setNotify(
    projectId: string,
    buildId: string,
    notify: BuildNotify | null,
    by: string | null,
  ): Promise<boolean>;
}

/** What the build reads about its code agent. */
export type BuildAgent = {
  facts: SandboxBuildAgent;
  repositoryId: number;
  /** The linked agent key, or null. */
  agentKey: string | null;
};

/** The real traces of an agent key. */
export interface TraceSource {
  /** The traces of the key in the last 30 days. */
  count(projectId: string, agentKey: string): Promise<number>;
  /** The newest traces as cases, redacted, at most `limit`. */
  cases(projectId: string, agentKey: string, limit: number): Promise<SandboxBuildCase[]>;
}

/** The project API key one build pushes with. */
export interface BuildKeys {
  create(projectId: string, name: string): Promise<{ id: string; plaintext: string }>;
  revoke(keyId: string): Promise<void>;
}

/** The sandbox versions a build reads and, when the build fails, takes out of use. */
export interface BuildVersions {
  /** The newest version pushed with this key. */
  pushedWith(projectId: string, keyId: string): Promise<{ id: string; status: string } | null>;
  status(projectId: string, versionId: string): Promise<string | null>;
  /** The name of the sandbox of a version, or null. */
  sandboxOf(projectId: string, versionId: string): Promise<string | null>;
  /** The sandbox of the newest version that a build of the code agent linked, or null. */
  agentSandbox(projectId: string, codeAgentId: string): Promise<string | null>;
  /** Whether a build of a code agent other than `codeAgentId` linked a version of the sandbox `name`. */
  sandboxOfOtherAgent(projectId: string, name: string, codeAgentId: string): Promise<boolean>;
  /** Marks a version of a failed build `failed`, so the last good version stays the newest ready. */
  withdraw(projectId: string, versionId: string, reason: string): Promise<void>;
}

/** The replay of one case on a version. */
export interface ReplayRunner {
  /** Starts a run; null when the run was refused. */
  start(
    subject: { organizationId: string; projectId: string },
    versionId: string,
    input: unknown,
  ): Promise<string | null>;
  /** The tool call names of an ended run (null: it failed), or `running`. */
  result(projectId: string, runId: string): Promise<string[] | null | "running">;
}

export type BuildJobDeps = {
  builds: BuildStore;
  agent(projectId: string, codeAgentId: string): Promise<BuildAgent | null>;
  tarball(projectId: string, repositoryId: number, sha: string): Promise<Uint8Array>;
  traces: TraceSource;
  /** The edition's builder; null in the open-source edition. */
  builder: SandboxBuilderPort | null;
  /**
   * The core's sandbox provider, whose VMs a build is lent; null without one. A builder that uses
   * no VM (`SandboxBuilderPort.uses`) builds without it.
   */
  vms: Pick<SandboxProvider, "startVm" | "exec" | "writeFile" | "deleteVm"> | null;
  /**
   * The push pipeline of the core with no key (`pushVersionInProcess`), lent as
   * `tools.pushVersion`. Absent: the builder can push only with its key.
   */
  pushVersion?(
    projectId: string,
    version: SandboxPushedVersion & { origin: VersionOrigin | null },
  ): Promise<{ versionId: string }>;
  keys: BuildKeys;
  versions: BuildVersions;
  limits: Pick<UsageLimitsPort, "dailyBudgetUsd">;
  spend: DailySpend;
  organizationOf(projectId: string): Promise<string | null>;
  /** Ratel's address as the VM reaches it. */
  callbackUrl(): string;
  /** Records what the builder spent as one model-call line that Ratel pays. */
  recordSpend(
    subject: { organizationId: string; projectId: string },
    usd: number,
    durationMs: number,
  ): void;
  now(): Date;
  /** Waits `ms`: the time the core gives the builder to return. Default: a timer. */
  wait?(ms: number): Promise<void>;
};

export type BuildDrainDeps = {
  builds: BuildStore;
  agentKeyOf(projectId: string, codeAgentId: string): Promise<string | null>;
  traces: TraceSource;
  versions: BuildVersions;
  replay: ReplayRunner;
  organizationOf(projectId: string): Promise<string | null>;
  /** Queues the build job. */
  queue(projectId: string, buildId: string): Promise<void>;
  /** Writes the builder's notes and sources on the agent's tool simulators. */
  saveToolNotes(projectId: string, codeAgentId: string, notes: SandboxToolNote[]): Promise<void>;
  /**
   * Records the ready version on the commit it was built at (`repository_commits`). A commit Ratel
   * never recorded (the first build, at the commit the agent was detected at) is recorded on the
   * default branch, unless the build is of a pull request.
   */
  recordVersion(
    build: Pick<SandboxBuild, "projectId" | "codeAgentId" | "commitSha" | "pullRequest">,
    versionId: string,
  ): Promise<void>;
  /** Sends the product event of a ready build. */
  observeReady(build: SandboxBuild): Promise<void>;
  now(): Date;
  /** The part of the step for source builds (`source-build/drain.ts`). Without it they wait. */
  sourceBuilds?: SourceDrainDeps;
};
