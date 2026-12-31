/**
 * The steps that `onboarding_status` lists, and the state of each. A state is read from data that
 * exists for other reasons (a linked repository, a first event, a scorer...); only a skip is stored
 * (`skip.ts`). The cards of the setup settle some of them (`plan/core.ts`, ADR-0040), and the rest
 * is for later. The order here is the usual one; `statusOrder` puts the steps of the cards first,
 * in the order of the plan.
 */

export const ONBOARDING_STEPS = [
  "name",
  "sample",
  "traces",
  "backfill",
  "dashboards",
  "alert",
  "scorer",
  "slack",
  "github",
  "sandbox",
  "evals",
] as const;

export type OnboardingStepId = (typeof ONBOARDING_STEPS)[number];

/** done: the data is there. running: background work will finish it. todo: nothing yet. */
export type StepFact = "done" | "running" | "todo";

export type StepState = StepFact | "skipped";

/**
 * What the data says of each step. A step without a fact is hidden: its switch is off for the
 * project, or (backfill) the edition reports no import.
 */
export type OnboardingFacts = Partial<Record<OnboardingStepId, StepFact>>;

export type OnboardingStep = { id: OnboardingStepId; state: StepState };

export type OnboardingFlow = {
  steps: OnboardingStep[];
  /** The first step to do, or null when what is left only waits on background work. */
  next: OnboardingStepId | null;
  /** Every step is done or skipped. */
  complete: boolean;
};

export function isOnboardingStep(value: unknown): value is OnboardingStepId {
  return typeof value === "string" && (ONBOARDING_STEPS as readonly string[]).includes(value);
}

/** The name step makes the project: it cannot be skipped. */
export function skippable(step: OnboardingStepId): boolean {
  return step !== "name";
}

function stateOf(
  step: OnboardingStepId,
  fact: StepFact,
  skipped: ReadonlySet<OnboardingStepId>,
): StepState {
  // Data wins over a skip: a step done or started later reads as what it is.
  if (fact !== "todo") return fact;
  return skipped.has(step) && skippable(step) ? "skipped" : "todo";
}

export function deriveFlow(
  facts: OnboardingFacts,
  skipped: ReadonlySet<OnboardingStepId>,
  /** The order of the plan (`plan/setup.ts`, `statusOrder`). */
  order: readonly OnboardingStepId[] = ONBOARDING_STEPS,
): OnboardingFlow {
  const steps = order.flatMap((id): OnboardingStep[] => {
    const fact = facts[id];
    return fact ? [{ id, state: stateOf(id, fact, skipped) }] : [];
  });
  return {
    steps,
    next: steps.find((step) => step.state === "todo")?.id ?? null,
    complete: steps.every((step) => step.state === "done" || step.state === "skipped"),
  };
}

/**
 * The sample step of `onboarding_status`, from the proposal card of the organization's sample
 * project. It asks for nothing, so with a sample it is done from the start. With no card (no sample project, or one seeded
 * before the cards) the step is hidden.
 */
export function sampleFact(card: "open" | "decided" | null): StepFact | undefined {
  return card === null ? undefined : "done";
}

/**
 * A repository linked, then its code agents detected. A detection that ran and found none leaves
 * the repository linked, which is the step.
 */
export function githubFact(input: {
  linkedRepositories: number;
  codeAgents: number;
  detecting: boolean;
}): StepFact {
  if (input.linkedRepositories === 0) return "todo";
  if (input.codeAgents === 0 && input.detecting) return "running";
  return "done";
}

/** Sandbox version statuses that will end in ready or failed without anyone acting. */
const BUILDING: ReadonlySet<string> = new Set(["uploading", "uploaded", "preparing"]);

/** A ready version; a version still building is on its way. */
export function sandboxFact(versionStatuses: readonly string[]): StepFact {
  if (versionStatuses.includes("ready")) return "done";
  if (versionStatuses.some((status) => BUILDING.has(status))) return "running";
  return "todo";
}

/** A first experiment (an eval run) that finished; one that still runs is on its way. */
export function evalsFact(experimentStates: readonly string[]): StepFact {
  if (experimentStates.some((state) => state !== "running")) return "done";
  return experimentStates.length > 0 ? "running" : "todo";
}
