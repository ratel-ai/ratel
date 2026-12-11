import { flowHref } from "@/lib/console/onboarding/flow/walk";
import { StepPanelFrame } from "./frame";
import { ScorerPicker } from "./scorer-picker";
import type { StepPanelProps } from "./types";

/** The scorer step: a ready-made scorer, or one the person writes, added in place. */
export function ScorerStep({ project, step }: StepPanelProps) {
  return (
    <StepPanelFrame
      step={step}
      description="Grade each run on what matters for this agent."
      done="This project has a scorer."
    >
      <ScorerPicker projectId={project.id} nextHref={flowHref(project.id)} />
    </StepPanelFrame>
  );
}
