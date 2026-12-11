import { ApiKeyCta } from "@/components/console/settings/ApiKeyCta";
import { hasUsableApiKey } from "@/lib/console/has-api-key";
import { QUICKSTART_KEY_ENV } from "@/lib/console/onboarding/quickstart";
import { StepPanelFrame } from "./frame";
import { TracesSetup } from "./traces-setup";
import type { StepPanelProps } from "./types";

/** The first trace: the "is ready" step's prompt for the coding agent, or the SDK snippets. */
export async function TracesStep({
  project,
  step,
  consoleHref,
  ratelUrl,
  ingestUrl,
}: StepPanelProps) {
  const hasApiKey = step.state === "done" ? true : await hasUsableApiKey(project.id);
  return (
    <StepPanelFrame
      step={step}
      description="Give this prompt to your coding agent. It wires Ratel in and checks the first trace."
      done="The first trace arrived."
      link={step.state === "done" ? { label: "Open traces", href: consoleHref } : undefined}
    >
      <TracesSetup
        projectId={project.id}
        projectName={project.name}
        serviceName={project.slug}
        ratelUrl={ratelUrl}
        ingestUrl={ingestUrl}
      />
      <p className="text-xs text-fg-subtle">
        The agent reads the key from{" "}
        <code className="font-mono text-fg-muted">{QUICKSTART_KEY_ENV}</code>.{" "}
        <ApiKeyCta
          projectId={project.id}
          hasApiKey={hasApiKey}
          className="text-fg-muted underline decoration-line-strong underline-offset-4 hover:text-fg"
        />
      </p>
    </StepPanelFrame>
  );
}
