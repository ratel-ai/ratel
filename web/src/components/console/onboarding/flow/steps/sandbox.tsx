import { StepPanelFrame } from "./frame";
import { SandboxSetup } from "./sandbox-setup";
import { SandboxWait } from "./sandbox-wait";
import type { StepPanelProps } from "./types";

/**
 * The sandbox step, in the card: the push steps of "New sandbox" and a wait that reads the first
 * version as it builds and turns ready.
 */
export function SandboxStep({ project, step, ratelUrl }: StepPanelProps) {
  return (
    <StepPanelFrame
      step={step}
      description="Package your agent so Ratel can run it on real cases."
      done="This project already has a ready sandbox."
    >
      <div className="flex flex-col gap-5">
        <SandboxSetup projectId={project.id} projectName={project.name} ratelUrl={ratelUrl} />
        {/* Keyed on the state: a refresh that moves it starts the wait again (a failed build, a new push). */}
        <SandboxWait
          key={step.state}
          projectId={project.id}
          now={step.state === "running" ? "running" : "todo"}
        />
      </div>
    </StepPanelFrame>
  );
}
