import { isOnboardingStep, type OnboardingStepId, type StepState } from "./steps";

/**
 * The onboarding's funnel as product events: a step shown in a state, and a step skipped. With
 * `project_created` and `first_trace_received` they say where people stop and how long each part
 * takes. A step's state is read from data, so a step done is a step shown as done: the page sends
 * `onboarding_step_viewed` once per tab for each step and state, and the funnel reads the first
 * "done" of a step as its completion. Pure: the server action reads the project and sends.
 */

const STATES: readonly StepState[] = ["todo", "running", "done", "skipped"];

export type StepEventProperties = {
  step: OnboardingStepId;
  state: StepState;
  /** Seconds since the project was made; null when its creation time is not known. */
  project_age_s: number | null;
};

/** The event's properties, or null for a step or a state the flow does not have. */
export function stepEventProperties(input: {
  step: unknown;
  state: unknown;
  projectCreatedAt: Date | null;
  now: Date;
}): StepEventProperties | null {
  if (!isOnboardingStep(input.step)) return null;
  const state = STATES.find((known) => known === input.state);
  if (!state) return null;
  const age = input.projectCreatedAt
    ? Math.max(0, Math.round((input.now.getTime() - input.projectCreatedAt.getTime()) / 1000))
    : null;
  return { step: input.step, state, project_age_s: age };
}

/** What the tab keeps per step and state, so each is sent once. */
export function stepSeenKey(projectId: string, step: string, state: string): string {
  return `ratel.onboarding.seen.${projectId}.${step}.${state}`;
}
