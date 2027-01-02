import type {
  OnboardingPlace,
  OnboardingPlan,
  OnboardingPlanItem,
  OnboardingPlanPort,
} from "@/lib/contracts/onboarding-plan";
import { CORE_PLAN, isCoreStep } from "./core";

/** The plan to use, and why it is not the edition's when that one is wrong. */
export type ResolvedPlan = { plan: OnboardingPlan; problem: string | null };

/**
 * The edition's plan when it is right, else the core's: a person never meets a plan with a step
 * that nobody can draw, a step two times, or no way to make a project.
 */
export function resolvePlan(port: OnboardingPlanPort | undefined): ResolvedPlan {
  if (!port?.plan) return { plan: CORE_PLAN, problem: null };
  try {
    const plan = port.plan(CORE_PLAN);
    const problem = planProblem(plan, new Set(Object.keys(port.steps ?? {})));
    return problem ? { plan: CORE_PLAN, problem } : { plan, problem: null };
  } catch (error) {
    return {
      plan: CORE_PLAN,
      problem: `It threw: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** What is wrong with a plan, in one sentence; null for a plan that can be used. */
export function planProblem(
  plan: OnboardingPlan,
  editionSteps: ReadonlySet<string>,
): string | null {
  if (!Array.isArray(plan?.before) || !Array.isArray(plan?.cards)) {
    return "It has no list of steps.";
  }
  const seen = new Set<string>();
  const placed: [OnboardingPlace, OnboardingPlanItem][] = [
    ...plan.before.map((item): [OnboardingPlace, OnboardingPlanItem] => ["before", item]),
    ...plan.cards.map((item): [OnboardingPlace, OnboardingPlanItem] => ["cards", item]),
  ];
  for (const [place, item] of placed) {
    if (typeof item?.id !== "string" || !STEP_ID.test(item.id)) {
      return `The step id ${JSON.stringify(item?.id)} is not valid.`;
    }
    if (seen.has(item.id)) return `The step ${item.id} is there two times.`;
    seen.add(item.id);
    if (!isCoreStep(item.id) && !editionSteps.has(item.id)) {
      return `The step ${item.id} is unknown.`;
    }
    if (!placesOf(item).includes(place)) return `The step ${item.id} cannot be in "${place}".`;
    if (item.role && item.role !== "step" && place === "before") {
      return `The step ${item.id} is a ${item.role} card: it can only be in "cards".`;
    }
  }
  // Nothing after it can show: the project exists then.
  if (plan.before.at(-1)?.id !== "name") {
    return 'It has no way to make a project: "name" must be the last step of "before".';
  }
  for (const item of plan.cards) {
    if (item.role !== "help") continue;
    if (!plan.cards.some(({ id, role }) => id === item.helps && role !== "help")) {
      return `The help card ${item.id} helps no card of the plan.`;
    }
  }
  return null;
}

const STEP_ID = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

/** A core step keeps the places that the core supports, whatever the edition writes. */
function placesOf(item: OnboardingPlanItem): readonly OnboardingPlace[] {
  const core = [...CORE_PLAN.before, ...CORE_PLAN.cards].find(({ id }) => id === item.id);
  return core?.places ?? item.places ?? [];
}
