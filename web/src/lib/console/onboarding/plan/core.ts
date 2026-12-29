import type { OnboardingStepId } from "@/lib/console/onboarding/flow/steps";
import type {
  CoreOnboardingStepId,
  OnboardingCardWords,
  OnboardingPlan,
} from "@/lib/contracts/onboarding-plan";

/**
 * The onboarding of the core (ADR-0040): one list of steps in order. To change the order, move a
 * line. An edition changes the list through `onboardingPlan`.
 */
export const CORE_PLAN: OnboardingPlan = {
  before: [{ id: "name", places: ["before"] }],
  cards: [
    // Only a card: GitHub's install page signs the project it comes back to, and a repository is
    // linked to a project, so there is nothing to connect before one exists.
    { id: "github", places: ["cards"] },
    { id: "traces", places: ["cards"] },
    { id: "first_run", places: ["cards"], needsRun: true },
    { id: "watch", places: ["cards"], needsRun: true },
  ],
};

/**
 * The steps of `onboarding_status` that each card settles: a card is done when one of them is, and
 * its skip is a skip of each. So an agent and a person read and change the same state.
 */
export const STEPS_OF_CARD: Readonly<Record<CoreOnboardingStepId, readonly OnboardingStepId[]>> = {
  name: ["name"],
  github: ["github"],
  traces: ["traces"],
  first_run: ["dashboards"],
  watch: ["alert", "scorer"],
};

/** The words of the core's cards, but for the first run, whose words come from the run (`first-run.ts`). */
export const CORE_WORDS: Readonly<Record<CoreOnboardingStepId, OnboardingCardWords>> = {
  name: {
    topic: ["Welcome", "New project"],
    title: "Hi, I’m your project agent",
    text: "I read your agent’s runs, find what goes wrong and propose the fix.",
    pose: "waving",
  },
  github: {
    topic: ["Setup", "GitHub"],
    title: "Connect GitHub",
    text: "I find your agents in the code, and I open pull requests with the fixes.",
    pose: "construction",
  },
  traces: {
    topic: ["Setup", "Tracing"],
    title: "Send your first trace",
    text: "Pick a way to connect. I listen for your first run here.",
    pose: "searching",
    // Nothing works without a run.
    quiet: null,
  },
  first_run: {
    topic: ["Setup", "First run"],
    title: "Your first run is in",
    text: "I can add a dashboard that follows your next runs.",
    pose: "celebration",
    quiet: "View trace",
  },
  watch: {
    topic: ["Setup", "Monitoring"],
    title: "What should I watch for you?",
    text: "I suggest three signals from your runs. You can change them at any time.",
    pose: "searching",
  },
};

export function isCoreStep(id: string): id is CoreOnboardingStepId {
  return Object.hasOwn(STEPS_OF_CARD, id);
}
