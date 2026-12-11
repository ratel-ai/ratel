import { StepPanelFrame } from "./frame";
import type { StepPanelProps } from "./types";

export function ScorerStep({ step, consoleHref }: StepPanelProps) {
  return (
    <StepPanelFrame
      step={step}
      description="A scorer grades each run on what matters for this agent, so you see when its answers get worse."
      done="This project has a scorer."
      link={{ label: step.state === "done" ? "Open scorers" : "Add a scorer", href: consoleHref }}
    />
  );
}
