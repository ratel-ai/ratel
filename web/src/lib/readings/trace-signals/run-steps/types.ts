/**
 * Run steps as a signal run stores them (`trace_signal_runs.summary.runSteps`, ADR-0020). Additive: a
 * run stored before step sequences, or while the `runSteps` switch was off, has none.
 */

export const RUN_STEPS_VERSION = 1 as const;

/** The step the rarer steps fold into once a project has more than the fold keeps. */
export const OTHER_STEP = "other";

/** What a step is, as the Traces view names it; `other` is the folded rare steps. */
export type RunStepKind = "model" | "tool" | "search" | "agent" | "step" | "other";

export interface StoredRunStep {
  /** `<kind>:<label>`, or `other`. */
  key: string;
  kind: RunStepKind;
  /** The step's name: the model, the tool, the agent, or the span's own name. */
  label: string;
  calls: number;
  /** Calls whose span ended in an error. */
  failed: number;
  /** Calls that repeat the same step right after it failed. */
  retries: number;
  medianMs: number;
  /** Median time less the steps inside it (RAT-1921). Absent on readings stored before it. */
  medianOwnMs?: number;
  /** Calls that were the top-level span of their trace, the run itself. Absent when none, and on older readings. */
  rootCalls?: number;
}

/** How many runs went from one step to the next, back-to-back repeats collapsed. */
export interface StoredStepHop {
  from: string;
  to: string;
  n: number;
}

/** Runs with the same steps in the same order. */
export interface StoredStepSequence {
  /** Turns (traces) with these steps. */
  runs: number;
  /** The conversations those turns came from (a turn without one counts alone). Absent before RAT-1919. */
  conversations?: number;
  /** Runs whose step that ended last (an agent's root, when it encloses the run) did not fail. */
  finished: number;
  /** Median run time, first step's start to last step's end. */
  medianMs: number;
  medianSteps: number;
  /** The shape's steps in order, each tallied over the shape's runs. */
  steps: StoredRunStep[];
}

export interface StoredRunSteps {
  version: typeof RUN_STEPS_VERSION;
  /** Turns read: a run is one trace (RAT-1919). */
  runs: number;
  /** The conversations the turns came from. Absent before RAT-1919. */
  conversations?: number;
  spansRead: number;
  /** The window had more spans than one reading reads: the newest were read. */
  truncated?: true;
  /** Every step, commonest first. */
  steps: StoredRunStep[];
  transitions: StoredStepHop[];
  /** The commonest shapes, commonest first. */
  shapes: StoredStepSequence[];
}

const KINDS: ReadonlySet<string> = new Set(["model", "tool", "search", "agent", "step", "other"]);

/** A stored reading, or null for one this code cannot read (older, newer or junk). */
export function parseStoredRunSteps(value: unknown): StoredRunSteps | null {
  if (!isObject(value) || value.version !== RUN_STEPS_VERSION) return null;
  if (!Array.isArray(value.steps) || !Array.isArray(value.shapes)) return null;
  if (!Array.isArray(value.transitions) || typeof value.runs !== "number") return null;
  if (!value.steps.every(isStep)) return null;
  if (!value.shapes.every((s) => isObject(s) && Array.isArray(s.steps) && s.steps.every(isStep)))
    return null;
  return value as unknown as StoredRunSteps;
}

function isStep(value: unknown): boolean {
  return (
    isObject(value) &&
    typeof value.key === "string" &&
    typeof value.label === "string" &&
    typeof value.kind === "string" &&
    KINDS.has(value.kind) &&
    typeof value.calls === "number"
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
