import { StepPanelFrame } from "./frame";
import type { StepPanelProps } from "./types";

export function AlertStep({ step, consoleHref }: StepPanelProps) {
  return (
    <StepPanelFrame
      step={step}
      description="Hear when errors, cost or a score cross a line."
      done="This project has an alert."
      link={{ label: step.state === "done" ? "Open alerts" : "Add an alert", href: consoleHref }}
    />
  );
}
