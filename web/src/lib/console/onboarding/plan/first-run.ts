import type { OnboardingCardWords } from "@/lib/contracts/onboarding-plan";
import { formatDuration } from "@/lib/synthesis/traces/v2/format";
import type { CardEvidenceData } from "@/lib/views/home/card-evidence";
import { CORE_WORDS } from "./core";

type FirstRun = Extract<CardEvidenceData, { kind: "run" }>;

/**
 * What the first run's card says, only from the run itself: how long it took and what came of it.
 * A run that is still open gives no time, and one that failed is said as it is.
 */
export function firstRunWords({ run, steps, moreSteps }: FirstRun): OnboardingCardWords {
  const words = CORE_WORDS.first_run;
  if (run.incomplete) {
    return {
      ...words,
      title: "Your first run is coming in",
      text: "I show its steps as they arrive.",
    };
  }
  const took = formatDuration(run.durationMs);
  if (run.failed) {
    // The deepest step that failed: the ones over it fail because of it.
    const cause = steps.slice(1).findLast(({ failed }) => failed);
    return {
      ...words,
      pose: "tangled",
      title: `Your first run failed after ${took}`,
      text: `${cause ? `${nameOf(cause)} returned an error. ` : ""}I can add a dashboard that shows failures as more runs arrive.`,
    };
  }
  // Without the run itself, which is the first row.
  const count = steps.length + moreSteps - 1;
  const came =
    run.errors > 0
      ? `It ended well, but ${run.errors} ${run.errors === 1 ? "step" : "steps"} failed.`
      : count > 1
        ? `All ${count} steps succeeded.`
        : "It succeeded.";
  return {
    ...words,
    title: `Your first run took ${took}`,
    text: `${came} I can add a dashboard that follows your next runs.`,
  };
}

/**
 * The name of a search is what an end user searched. These words also go to an API key and to the
 * project agent over MCP, with no check of the content permission (`mcp/operations/content-access.ts`),
 * so they say only what the step was. A member reads the search in the steps beside the card.
 */
const nameOf = ({ kind, name }: FirstRun["steps"][number]) =>
  kind === "search" ? "A search" : name;
