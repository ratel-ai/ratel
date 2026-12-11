import { StepPanelFrame } from "./frame";
import type { StepPanelProps } from "./types";

export function DashboardsStep({ step, consoleHref }: StepPanelProps) {
  return (
    <StepPanelFrame
      step={step}
      description="A dashboard keeps the figures you check often on one page. Start from a template or build your own."
      done="This project has a dashboard."
      link={{
        label: step.state === "done" ? "Open dashboards" : "Add a dashboard",
        href: consoleHref,
      }}
    />
  );
}
