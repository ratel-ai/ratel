import { StepPanelFrame } from "./frame";
import type { StepPanelProps } from "./types";

/** The project exists, so this step is done: it shows the name, read-only. */
export function NameStep({ project, step }: StepPanelProps) {
  return (
    <StepPanelFrame
      step={step}
      description="The project holds what Ratel learns about one agent: its traces, scores and alerts."
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg border border-line bg-rail px-4 py-3 text-sm">
        <dt className="text-fg-subtle">Name</dt>
        <dd className="min-w-0 truncate text-fg">{project.name}</dd>
        <dt className="text-fg-subtle">Service name</dt>
        <dd translate="no" className="min-w-0 truncate font-mono text-xs leading-5 text-fg-muted">
          {project.slug}
        </dd>
      </dl>
    </StepPanelFrame>
  );
}
