import Link from "next/link";
import { NewSandboxDialog } from "@/components/console/sandboxes/NewSandboxDialog";
import { StepPanelFrame } from "./frame";
import type { StepPanelProps } from "./types";

export function SandboxStep({ project, step, consoleHref, ratelUrl }: StepPanelProps) {
  return (
    <StepPanelFrame
      step={step}
      description="A sandbox is an image of your agent that Ratel can run, so evals and the playground try it on real cases."
      done="This project has a ready sandbox."
      link={step.state === "done" ? { label: "Open sandboxes", href: consoleHref } : undefined}
    >
      <div className="flex flex-wrap items-center gap-3">
        <NewSandboxDialog projectId={project.id} projectName={project.name} ratelUrl={ratelUrl} />
        <Link
          href={consoleHref}
          className="text-ui text-fg-muted underline decoration-line-strong underline-offset-4 hover:text-fg"
        >
          Open sandboxes
        </Link>
      </div>
    </StepPanelFrame>
  );
}
