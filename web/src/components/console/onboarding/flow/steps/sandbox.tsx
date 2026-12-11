import { NewSandboxDialog } from "@/components/console/sandboxes/NewSandboxDialog";
import { StepPanelFrame } from "./frame";
import type { StepPanelProps } from "./types";

/** The sandbox step: how to push one, in a dialog over the card; the step reads a ready version. */
export function SandboxStep({ project, step, ratelUrl }: StepPanelProps) {
  return (
    <StepPanelFrame
      step={step}
      description="Package your agent so Ratel can run it on real cases."
      done="This project already has a ready sandbox."
    >
      <div className="flex flex-wrap items-center gap-3">
        <NewSandboxDialog projectId={project.id} projectName={project.name} ratelUrl={ratelUrl} />
      </div>
    </StepPanelFrame>
  );
}
