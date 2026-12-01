import { type BuildReason, type BuildState, MIN_TRACES, REASON_TEXT, waitingReason } from "./state";

/** The state of one stage of the build page. */
export type StageState = "done" | "active" | "todo" | "failed";

export type BuildStage = {
  key: "setting_up" | "building" | "ready";
  label: "Setting up" | "Building" | "Ready";
  state: StageState;
};

/** What the build page renders: three stages, and why the build waits or failed. */
export type BuildStagesView = {
  stages: [BuildStage, BuildStage, BuildStage];
  /** With `waiting_for_traces`: the traces still needed, and the words for a person. */
  waiting: { tracesNeeded: number; text: string } | null;
  /** With `failed`: the reason, and the words for a person. */
  failure: { reason: BuildReason; text: string } | null;
};

export type BuildStagesInput = {
  state: BuildState;
  reason: BuildReason | null;
  /** Whether the build left `queued` (its `startedAt` is set): a failed build failed in Building. */
  started: boolean;
  /** With `waiting_for_traces`: the traces still needed. */
  tracesNeeded?: number | null;
};

/**
 * The stages of the build page (`/project/<id>/sandboxes/builds/<buildId>`): `queued` is
 * "Setting up", `building` is "Building", `ready` is "Ready". A build that waits for traces has
 * every stage to do; a failed build fails "Setting up" when it never started, else "Building".
 */
export function buildStages(build: BuildStagesInput): BuildStagesView {
  const [setup, building, ready] = STATES[stateKey(build)];
  const stages: BuildStagesView["stages"] = [
    { key: "setting_up", label: "Setting up", state: setup },
    { key: "building", label: "Building", state: building },
    { key: "ready", label: "Ready", state: ready },
  ];
  const needed = Math.max(0, build.tracesNeeded ?? MIN_TRACES);
  const reason = build.reason ?? "error";
  return {
    stages,
    waiting:
      build.state === "waiting_for_traces"
        ? { tracesNeeded: needed, text: waitingReason(MIN_TRACES - needed) }
        : null,
    failure: build.state === "failed" ? { reason, text: REASON_TEXT[reason] } : null,
  };
}

type StateKey = Exclude<BuildState, "failed"> | "failed_setup" | "failed_build";

const STATES: Readonly<Record<StateKey, [StageState, StageState, StageState]>> = {
  waiting_for_traces: ["todo", "todo", "todo"],
  queued: ["active", "todo", "todo"],
  building: ["done", "active", "todo"],
  ready: ["done", "done", "done"],
  failed_setup: ["failed", "todo", "todo"],
  failed_build: ["done", "failed", "todo"],
};

function stateKey(build: BuildStagesInput): StateKey {
  if (build.state !== "failed") return build.state;
  return build.started ? "failed_build" : "failed_setup";
}
