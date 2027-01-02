/**
 * The onboarding flow: the steps a new project goes through, in order, and the state of each.
 * A state is read from data that exists for other reasons (a linked repository, a first event, a
 * scorer...); only a skip is stored (`store.ts`). The console's /onboarding and the MCP operations
 * (`onboarding_status`) read the same model.
 *
 * The first run explains before it asks, and never ends on a dead end. A person who just signed
 * up does not know yet what Ratel is, so the sample comes right after the name: what Ratel does
 * in three parts (find, fix, guard) on an example agent, to look at and click through. Then the one thing Ratel
 * cannot work without, the person's own runs: a first trace, by the way that fits where the
 * agent is today, and an import of the runs traced elsewhere where the edition has one. Then a
 * dashboard, and an alert once a run is in (an alert watches runs: before there is one it has
 * nothing to watch). The rest is for later (`LATER_STEPS`), from the Overview's checklist.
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

/**
 * The steps that are never part of the first run: a scorer asks for a judgment a new person
 * cannot make yet, and Slack, GitHub, the sandbox and evals each need a setup of their own. The
 * console's /onboarding ends before them; the Overview's checklist and `onboarding_status` still
 * list them, and each opens in the flow by its address.
 */
export const LATER_STEPS: ReadonlySet<OnboardingStepId> = new Set([
  "scorer",
  "slack",
  "github",
  "sandbox",
  "evals",
]);

export function laterStep(step: OnboardingStepId): boolean {
  return LATER_STEPS.has(step);
}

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

/** A flow of these steps, with its own next step and its own end. */
export function flowOfSteps(steps: OnboardingStep[]): OnboardingFlow {
  return {
    steps,
    next: steps.find((step) => step.state === "todo")?.id ?? null,
    complete: steps.every((step) => step.state === "done" || step.state === "skipped"),
  };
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
  return flowOfSteps(steps);
}

/**
 * The first run of a flow: its steps without the ones for later, with its own next step and its
 * own end. The alert step is in it only once the first trace is in. The console's /onboarding
 * walks this.
 */
export function firstRun(flow: OnboardingFlow): OnboardingFlow {
  const tracesIn = flow.steps.some((step) => step.id === "traces" && step.state === "done");
  const steps = flow.steps.filter(
    (step) => !laterStep(step.id) && (step.id !== "alert" || tracesIn),
  );
  return flowOfSteps(steps);
}

/**
 * The sample step, from the proposal card of the organization's sample project. The step shows
 * what Ratel does on an example and asks for nothing, so with a sample it is done from the start:
 * it never sits on a list of things left to do. With no card (no sample project, or one seeded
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
