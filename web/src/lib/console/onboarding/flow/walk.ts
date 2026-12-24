import {
  flowOfSteps,
  isOnboardingStep,
  ONBOARDING_STEPS,
  type OnboardingFlow,
  type OnboardingStepId,
  skippable,
} from "./steps";

/**
 * How the console walks the flow: `/onboarding/<projectId>?step=<id>` shows one step at a time
 * beside a stepper, and the Overview shows the steps left as a checklist. Pure: the page reads
 * `readOnboardingFlow`, the model `onboarding_status` returns, and asks these.
 */

/** A step as the stepper and the checklist draw it. `next` is the flow's next step to do. */
export type WalkState = "done" | "running" | "skipped" | "next" | "todo";

export type WalkItem = { id: OnboardingStepId; state: WalkState; selected: boolean };

function walkState(flow: OnboardingFlow, step: OnboardingFlow["steps"][number]): WalkState {
  if (step.state === "todo" && step.id === flow.next) return "next";
  return step.state;
}

/** The flow's steps in its order (hidden ones are not in it), the shown one marked. */
export function stepperItems(flow: OnboardingFlow, selected: OnboardingStepId | null): WalkItem[] {
  return flow.steps.map((step) => ({
    id: step.id,
    state: walkState(flow, step),
    selected: step.id === selected,
  }));
}

/**
 * The step the page shows: the one asked for when the flow has it, else the next one to do, else
 * one that is running, else the last.
 */
export function selectStep(
  flow: OnboardingFlow,
  requested: string | string[] | undefined,
): OnboardingStepId {
  const asked = Array.isArray(requested) ? requested[0] : requested;
  if (isOnboardingStep(asked) && flow.steps.some((step) => step.id === asked)) return asked;
  if (flow.next) return flow.next;
  const running = flow.steps.find((step) => step.state === "running");
  return running?.id ?? flow.steps[flow.steps.length - 1]?.id ?? "name";
}

/** The shown step after this one, whatever its state; null after the last. */
export function stepAfter(flow: OnboardingFlow, step: OnboardingStepId): OnboardingStepId | null {
  const index = flow.steps.findIndex((item) => item.id === step);
  return index < 0 ? null : (flow.steps[index + 1]?.id ?? null);
}

/** The shown step before this one; null before the first. */
export function stepBefore(flow: OnboardingFlow, step: OnboardingStepId): OnboardingStepId | null {
  const index = flow.steps.findIndex((item) => item.id === step);
  return index <= 0 ? null : (flow.steps[index - 1]?.id ?? null);
}

/** Where a step sits among the shown ones, counted from one: the page's "2 / 9". */
export function stepPlace(
  flow: OnboardingFlow,
  step: OnboardingStepId,
): { index: number; total: number } {
  return { index: flow.steps.findIndex((item) => item.id === step) + 1, total: flow.steps.length };
}

/**
 * How far the flow has come, from 0 to 1: the share of its steps done or skipped. The edition's
 * backdrop fills with it.
 */
export function flowLevel(flow: OnboardingFlow): number {
  if (flow.steps.length === 0) return 0;
  const settled = flow.steps.filter((step) => step.state === "done" || step.state === "skipped");
  return settled.length / flow.steps.length;
}

/** The flow of a project: it opens on the next step to do. */
export function flowHref(projectId: string): string {
  return `/onboarding/${encodeURIComponent(projectId)}`;
}

/**
 * The closing screen of the first run (`?step=ready`): what is set, what happens next, and the
 * way into the project. It is the walk's end and no step of the flow: nothing is done on it.
 */
export const READY = "ready";

export function readyHref(projectId: string): string {
  return `${flowHref(projectId)}?step=${READY}`;
}

/**
 * The steps the closing screen offers as connections (`readyRows`): each is done in the flow's
 * card and comes back to that screen, which then offers the other one.
 */
export const READY_OFFERS: ReadonlySet<OnboardingStepId> = new Set(["slack", "github"]);

/** A step's address in the console's flow. */
export function flowStepHref(projectId: string, step: OnboardingStepId): string {
  return `${flowHref(projectId)}?step=${step}`;
}

/** The Overview checklist: the steps left, to do or running, then the skipped ones. */
export function checklistItems(flow: OnboardingFlow): WalkItem[] {
  const items = stepperItems(flow, null).filter((item) => item.state !== "done");
  // A step skipped "for now" stays on the list, after the ones to do: skipping is not doing.
  return [
    ...items.filter((item) => item.state !== "skipped"),
    ...items.filter((item) => item.state === "skipped"),
  ];
}

/** How many steps the checklist counts as done: done ones only, never a skipped one. */
export function checklistDone(flow: OnboardingFlow): number {
  return flow.steps.filter((step) => step.state === "done").length;
}

/**
 * The checklist shows while a step is left for the person to do. Complete, dismissed, or waiting
 * only on background work (a detection, a build), it hides. It also hides while the first trace
 * is still to come: the Overview then shows its one guide to send it, and a list of a dashboard,
 * an alert and a scorer to add would be asking for things that have no runs to work on yet.
 */
export function checklistVisible(flow: OnboardingFlow): boolean {
  if (flow.steps.some((step) => step.id === "traces" && step.state === "todo")) return false;
  return flow.next !== null;
}

/** The flow as a page shows it that asks for `id` somewhere else: without that step. */
export function withoutStep(flow: OnboardingFlow, id: OnboardingStepId): OnboardingFlow {
  return flowOfSteps(flow.steps.filter((step) => step.id !== id));
}

/**
 * What dismissing the checklist stores: a skip of every step left, running ones too, so one that
 * fails later reads as skipped and does not bring the checklist back. A step that gets its data
 * still reads as done.
 */
export function dismissedSteps(flow: OnboardingFlow): OnboardingStepId[] {
  return flow.steps
    .filter((step) => step.state !== "done" && step.state !== "skipped" && skippable(step.id))
    .map((step) => step.id);
}

/**
 * The first trace is awaited: its step is still to do (a skipped one is not awaited) and the page
 * shows a step after it. The flow then says so in its pill, and the person goes on meanwhile. On
 * a step before it (the sample) nothing is awaited yet: the person has not been asked for it.
 */
export function awaitsFirstTrace(flow: OnboardingFlow, shown: OnboardingStepId): boolean {
  if (ONBOARDING_STEPS.indexOf(shown) <= ONBOARDING_STEPS.indexOf("traces")) return false;
  return flow.steps.some((step) => step.id === "traces" && step.state === "todo");
}
