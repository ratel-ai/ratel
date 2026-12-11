import type { OnboardingStepId } from "./steps";
import type { WalkItem } from "./walk";

/** The three parts of the flow, in order. */
export const ONBOARDING_PHASES = ["connect", "observe", "improve"] as const;

export type OnboardingPhase = (typeof ONBOARDING_PHASES)[number];

export const PHASE_TITLE: Readonly<Record<OnboardingPhase, string>> = {
  connect: "Connect",
  observe: "Observe",
  improve: "Improve",
};

/** Which part each step belongs to. A new step needs its part here (the type asks for it). */
export const STEP_PHASE: Readonly<Record<OnboardingStepId, OnboardingPhase>> = {
  name: "connect",
  github: "connect",
  slack: "connect",
  traces: "connect",
  backfill: "observe",
  scorer: "observe",
  alert: "observe",
  dashboards: "observe",
  sandbox: "improve",
  evals: "improve",
};

export type PhaseGroup = {
  phase: OnboardingPhase;
  items: WalkItem[];
  /** Steps done or skipped. */
  settled: number;
  /** The shown step is in this part. */
  current: boolean;
};

/** The shown steps by part, in the flow's order; a part with no shown step is left out. */
export function phaseGroups(items: readonly WalkItem[]): PhaseGroup[] {
  return ONBOARDING_PHASES.flatMap((phase): PhaseGroup[] => {
    const own = items.filter((item) => STEP_PHASE[item.id] === phase);
    if (own.length === 0) return [];
    return [
      {
        phase,
        items: own,
        settled: own.filter((item) => item.state === "done" || item.state === "skipped").length,
        current: own.some((item) => item.selected),
      },
    ];
  });
}
