import { StepPanelFrame } from "./frame";
import type { StepPanelProps } from "./types";

export function AlertStep({ step, consoleHref }: StepPanelProps) {
  return (
    <StepPanelFrame
      step={step}
      description="An alert tells you when a figure crosses a line: errors, cost, a score dropping."
      done="This project has an alert."
      link={{ label: step.state === "done" ? "Open alerts" : "Add an alert", href: consoleHref }}
    />
  );
}
