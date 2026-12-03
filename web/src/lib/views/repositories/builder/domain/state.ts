import type { SandboxBuildRefusal, SandboxBuildStatus } from "@/lib/contracts/sandbox-builder";

/** What a person reads when the deployment has no builder (the open-source edition). */
export const BUILDER_UNAVAILABLE_MESSAGE = "Simulated sandboxes are part of Ratel Cloud.";

/** The states of a build: see `sandbox_builds`. */
export type BuildState = "waiting_for_traces" | "queued" | "building" | "ready" | "failed";

/** What a build makes: a simulated sandbox, or the customer's image from the source. */
export type BuildKind = "simulated" | "source";

/** The steps of `building`: the builder, the pushed version's image, the replay. */
export type BuildPhase = "builder" | "image" | "replay";

/**
 * Why a build failed. `budget_reached`: the builder passed its USD or time limit;
 * `daily_budget`: the organization's `repo_builder` budget for today is used;
 * `builder_failed`: the builder ended with an error; `no_version`: it pushed no version;
 * `version_failed`: the pushed version did not get ready; `replay_failed`: no replay case ran;
 * `superseded`: a newer commit took its place; `not_configured`: no builder or no VM provider;
 * `service_off` and `quota_exceeded`: the service that builds (Ratel Cloud) refused the build for
 * its organization; `wrong_sandbox`: the version names a sandbox that is not the code agent's own;
 * `error`: an error of Ratel. A source build (decision source-build-limits): `build_failed`: the
 * Dockerfile or the smoke check failed; `timeout`: it passed 20 minutes; `build_limit_reached`:
 * the organization's source builds for today are used.
 */
export type BuildReason =
  | "budget_reached"
  | "daily_budget"
  | "builder_failed"
  | "no_version"
  | "version_failed"
  | "replay_failed"
  | "superseded"
  | "not_configured"
  | "service_off"
  | "quota_exceeded"
  | "wrong_sandbox"
  | "error"
  | "build_failed"
  | "timeout"
  | "build_limit_reached";

/** Why a build failed, for a person. */
export const REASON_TEXT: Readonly<Record<BuildReason, string>> = {
  budget_reached:
    "The builder reached its limit of 5 USD or 25 minutes, or the daily builder budget of Ratel Cloud (budget_exceeded). The last good version stays active.",
  daily_budget: "The organization's builder budget for today is used. Build again tomorrow.",
  builder_failed: "The builder ended with an error. Read the log.",
  no_version: "The builder pushed no version. Read the log.",
  version_failed: "The pushed version did not get ready.",
  replay_failed: "No real trace replayed on the new version.",
  superseded: "A newer commit took its place.",
  not_configured: "This deployment has no builder or no sandbox provider.",
  service_off:
    "Ratel Cloud does not build sandboxes for this organization now (service_off). Use Your image, or turn the builder on in Ratel Cloud.",
  quota_exceeded:
    "A quota of the Ratel Cloud organization is reached (quota_exceeded). Build again when it resets.",
  wrong_sandbox:
    "The builder named another sandbox of the project. A build pushes only to the sandbox of its code agent. Read the log.",
  error: "The build stopped on an error of Ratel. Build again.",
  build_failed: "The image did not build or did not pass its smoke check. Read the log.",
  timeout: "The build passed its limit of 20 minutes. The last good version stays active.",
  build_limit_reached:
    "The organization's builds on Ratel for today are used. The last good version stays active.",
};

/** One real trace that the replay runs again on the new version. */
export type ReplayCase = {
  traceId: string;
  input: unknown;
  /** The names of the tool calls of the trace, in order. */
  expected: string[];
  /** The run of the replay, once started. */
  runId?: string;
  /** The names of the run's tool calls, once it ended; null when the run failed. */
  actual?: string[] | null;
};

/** The limits of one build (decision builder-limits). */
export const BUILD_LIMITS = {
  /** The builder stops at this spend, with `budget_reached`. */
  budgetUsd: 5,
  /** The builder stops after this time, with `budget_reached`. */
  builderMs: 25 * 60_000,
  /** The pushed version must be ready within this time. */
  imageMs: 30 * 60_000,
  /** The replay runs must end within this time. */
  replayMs: 20 * 60_000,
} as const;

/** The traces of the linked agent key a build needs (decision two-paths). */
export const MIN_TRACES = 20;
/** The real traces the builder gets as replay cases, and the replay runs. */
export const MAX_REPLAY_CASES = 20;

const MOVES: Readonly<Record<BuildState, readonly BuildState[]>> = {
  waiting_for_traces: ["queued", "failed"],
  queued: ["building", "failed"],
  building: ["ready", "failed"],
  ready: [],
  failed: [],
};

/** Whether a build may move from one state to another. `ready` and `failed` are the end. */
export function canMove(from: BuildState, to: BuildState): boolean {
  return MOVES[from].includes(to);
}

export function isEnd(state: BuildState): boolean {
  return MOVES[state].length === 0;
}

/** The first state of a new build: `queued` with enough traces, else `waiting_for_traces`. */
export function firstState(traceCount: number): BuildState {
  return traceCount >= MIN_TRACES ? "queued" : "waiting_for_traces";
}

/** The words of `waiting_for_traces` for the customer: how many traces are still needed. */
export function waitingReason(traceCount: number): string {
  const missing = tracesNeeded(traceCount);
  return `The build starts when ${MIN_TRACES} traces of this agent arrived: ${traceCount} so far, ${missing} more needed.`;
}

/** The traces still needed before a build that waits for traces starts. */
export function tracesNeeded(traceCount: number): number {
  return Math.max(0, MIN_TRACES - traceCount);
}

/**
 * The faithfulness of a version: the share of replayed cases whose tool call names, in order,
 * equal those of the production trace. A case whose run failed counts as a miss. Null with no case.
 */
export function faithfulness(
  cases: ReadonlyArray<Pick<ReplayCase, "expected" | "actual">>,
): number | null {
  if (cases.length === 0) return null;
  const matched = cases.filter(
    (c) =>
      Array.isArray(c.actual) &&
      c.actual.length === c.expected.length &&
      c.actual.every((name, i) => name === c.expected[i]),
  ).length;
  return matched / cases.length;
}

/**
 * The reason of a build step that did not succeed: its time and USD limits are one reason. A
 * refusal of the service that builds is the reason of its own.
 */
export function reasonOfBuilder(
  status: Exclude<SandboxBuildStatus, "succeeded">,
  refused?: SandboxBuildRefusal,
): BuildReason {
  if (status === "over_budget" || status === "timed_out") return "budget_reached";
  return refused ?? "builder_failed";
}
