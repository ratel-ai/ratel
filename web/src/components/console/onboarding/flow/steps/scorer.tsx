import { loadScorerFacts } from "@/lib/console/onboarding/flow/scorer-facts";
import { scorerStarters } from "@/lib/console/onboarding/flow/scorer-starters";
import { flowHref } from "@/lib/console/onboarding/flow/walk";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { StepPanelFrame } from "./frame";
import { ScorerPicker } from "./scorer-picker";
import type { StepPanelProps } from "./types";

/**
 * The scorer step: a ready-made scorer the project's traces can carry (the judge only with
 * content, the speed check at about twice the p95 on a base), or one the person writes, added in
 * place.
 */
export async function ScorerStep({ project, step }: StepPanelProps) {
  const facts =
    step.state === "done"
      ? NO_FACTS
      : await loadOrFallback({
          operation: "onboarding_scorer_facts",
          distinctId: `project:${project.id}`,
          fallback: NO_FACTS,
          load: () => loadScorerFacts(project.id),
        });
  return (
    <StepPanelFrame
      step={step}
      description="Grade each run on what matters for this agent."
      done="This project already has a scorer."
    >
      <ScorerPicker
        projectId={project.id}
        nextHref={flowHref(project.id)}
        starters={scorerStarters(facts)}
      />
    </StepPanelFrame>
  );
}

const NO_FACTS = { content: false, p95Ms: null };
