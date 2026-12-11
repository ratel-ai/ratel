import { firstEvalSetup } from "@/lib/console/onboarding/flow/first-eval";
import { flowHref, flowStepHref } from "@/lib/console/onboarding/flow/walk";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import type { FormContext } from "@/lib/views/evals/eval-form";
import { dialogData } from "@/lib/views/evals/pages-load";
import { EvalPicker } from "./eval-picker";
import { StepPanelFrame } from "./frame";
import type { StepPanelProps } from "./types";

const NO_CONTEXT: FormContext = { sandboxes: [], library: [] };

/**
 * The evals step, done in place: a first eval of the ready sandbox, made and run with the evals
 * page's own routes. It reads the sandboxes and scorers as the "New eval" dialog does.
 */
export async function EvalsStep({ project, step }: StepPanelProps) {
  const ctx =
    step.state === "done"
      ? NO_CONTEXT
      : await loadOrFallback({
          operation: "onboarding_first_eval",
          distinctId: `project:${project.id}`,
          fallback: NO_CONTEXT,
          load: async (): Promise<FormContext> => {
            const { sandboxes, library } = await dialogData(project.id);
            return { sandboxes, library };
          },
        });
  return (
    <StepPanelFrame
      step={step}
      description="See what a change does before you ship it."
      done="This project already has an eval run."
    >
      <EvalPicker
        projectId={project.id}
        nextHref={flowHref(project.id)}
        ctx={ctx}
        setup={firstEvalSetup(ctx)}
        sandboxHref={flowStepHref(project.id, "sandbox")}
        scorerHref={flowStepHref(project.id, "scorer")}
      />
    </StepPanelFrame>
  );
}
