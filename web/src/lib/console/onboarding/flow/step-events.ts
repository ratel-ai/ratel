import type { StepState } from "./steps";

/**
 * The onboarding's funnel as product events: a setup card shown in a state, its action, and its
 * skip, each with the id of the step in the plan and its place. With
 * `project_created` and `first_trace_received` they say where people stop and how long each part
 * takes. A step's state is read from data, so a step done is a step shown as done: the page sends
 * `onboarding_step_viewed` once per tab for each step and state, and the funnel reads the first
 * "done" of a step as its completion. Pure: the server action reads the project and sends.
 */

const STATES: readonly StepState[] = ["todo", "running", "done", "skipped"];

export type StepEventProperties = {
  /** A step of the plan (`plan/core.ts`, or the edition's), or of `onboarding_status`. */
  step: string;
  state: StepState;
  /** Its place in the count, from one, and the count; null for a card that is not in it. */
  place: number | null;
  total: number | null;
  /** Seconds since the project was made; null when its creation time is not known. */
  project_age_s: number | null;
};

/** The event's properties, or null for a step or a state that the plan does not have. */
export function stepEventProperties(input: {
  step: unknown;
  state: unknown;
  /** The ids that the plan of this deployment has. */
  known: readonly string[];
  place?: unknown;
  total?: unknown;
  projectCreatedAt: Date | null;
  now: Date;
}): StepEventProperties | null {
  const step = input.known.find((id) => id === input.step);
  if (!step) return null;
  const state = STATES.find((known) => known === input.state);
  if (!state) return null;
  const age = input.projectCreatedAt
    ? Math.max(0, Math.round((input.now.getTime() - input.projectCreatedAt.getTime()) / 1000))
    : null;
  return {
    step,
    state,
    place: countOf(input.place),
    total: countOf(input.total),
    project_age_s: age,
  };
}

/** A small count from the browser, else null: it never reaches the event as sent. */
function countOf(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value < 100
    ? value
    : null;
}

/** What the tab keeps per step and state, so each is sent once. */
export function stepSeenKey(projectId: string, step: string, state: string): string {
  return `ratel.onboarding.seen.${projectId}.${step}.${state}`;
}
