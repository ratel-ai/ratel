import { StepPanelFrame } from "./frame";
import type { StepPanelProps } from "./types";

export function EvalsStep({ step, consoleHref }: StepPanelProps) {
  return (
    <StepPanelFrame
      step={step}
      description="An eval runs the sandboxed agent on a dataset of cases from your traces, scores each one and compares with a baseline, so you see what a change does before you ship it."
      done="This project has run an eval."
      link={{ label: step.state === "done" ? "Open evals" : "Set up evals", href: consoleHref }}
    >
      <p className="text-sm text-fg-muted">
        Your coding agent can do it over MCP: ask it to follow{" "}
        <code className="font-mono text-xs text-fg">evals_setup_guide</code>, from the dataset to a
        pinned baseline.
      </p>
    </StepPanelFrame>
  );
}
