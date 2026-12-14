import { ApiKeyCta } from "@/components/console/settings/ApiKeyCta";
import { RunTimeline } from "@/components/console/traces/RunTimeline";
import { hasUsableApiKey } from "@/lib/console/has-api-key";
import { firstTracePreview } from "@/lib/console/onboarding/flow/trace-preview";
import { QUICKSTART_KEY_ENV } from "@/lib/console/onboarding/quickstart";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { FirstTraceWait } from "./first-trace-wait";
import { StepPanelFrame } from "./frame";
import { TracesSetup } from "./traces-setup";
import type { StepPanelProps } from "./types";

/**
 * The first trace: the "is ready" step's prompt for the coding agent, or the SDK snippets. Once it
 * arrived, the newest trace's run shows in place; a failed read shows only the note.
 */
export async function TracesStep({ project, step, ratelUrl, ingestUrl }: StepPanelProps) {
  const done = step.state === "done";
  const [hasApiKey, preview] = await Promise.all([
    done ? true : hasUsableApiKey(project.id),
    done
      ? loadOrFallback({
          operation: "onboarding_trace_preview",
          distinctId: `project:${project.id}`,
          fallback: null,
          load: () => firstTracePreview(project.id),
        })
      : null,
  ]);
  return (
    <StepPanelFrame
      step={step}
      description="Connect your agent and check its first trace."
      done="The first trace arrived."
      donePreview={preview ? <RunTimeline timeline={preview} compact /> : null}
    >
      <div className="flex flex-col gap-5">
        <TracesSetup
          projectId={project.id}
          projectName={project.name}
          serviceName={project.slug}
          ratelUrl={ratelUrl}
          ingestUrl={ingestUrl}
          keyNote={
            <p className="text-xs text-fg-subtle">
              The key goes in <code className="font-mono text-fg-muted">{QUICKSTART_KEY_ENV}</code>.{" "}
              <ApiKeyCta
                projectId={project.id}
                hasApiKey={hasApiKey}
                className="text-fg-muted underline decoration-line-strong underline-offset-4 hover:text-fg"
              />
            </p>
          }
        />
        <FirstTraceWait projectId={project.id} />
      </div>
    </StepPanelFrame>
  );
}
