import { StepPanelFrame } from "./frame";
import type { StepPanelProps } from "./types";

export function EvalsStep({ step, consoleHref }: StepPanelProps) {
  return (
    <StepPanelFrame
      step={step}
      description="See what a change does before you ship it."
      done="This project has run an eval."
      link={{ label: step.state === "done" ? "Open evals" : "Set up evals", href: consoleHref }}
    />
  );
}
