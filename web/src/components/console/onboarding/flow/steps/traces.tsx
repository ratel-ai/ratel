import { CircleCheck } from "lucide-react";
import { ApiKeyCta } from "@/components/console/settings/ApiKeyCta";
import { RunTimeline } from "@/components/console/traces/RunTimeline";
import { composition } from "@/lib/composition";
import { hasUsableApiKey } from "@/lib/console/has-api-key";
import { projectRoot } from "@/lib/console/navigation";
import { readFirstLook } from "@/lib/console/onboarding/flow/first-look";
import { firstTraceRead } from "@/lib/console/onboarding/flow/trace-preview";
import { flowStepHref } from "@/lib/console/onboarding/flow/walk";
import { QUICKSTART_KEY_ENV } from "@/lib/console/onboarding/quickstart";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { StepPanelFrame } from "./frame";
import { TraceCheckList } from "./trace-check-list";
import { TracesSetup } from "./traces-setup";
import { TracesWait } from "./traces-wait";
import type { StepPanelProps } from "./types";

/**
 * The first trace: the prompt for the coding agent, or the SDK snippets, and a test trace to
 * prove the address. The person does not wait on this step: its action goes on, and the flow's
 * pill says when the trace is in. Once it arrived, the newest trace's run shows in place, with
 * what it lets Ratel read (`traceCheck`) and how far the first reading is (`firstLook`); a failed
 * read shows only the note.
 */
export async function TracesStep({ project, step, nextHref, ratelUrl, ingestUrl }: StepPanelProps) {
  const done = step.state === "done";
  const distinctId = `project:${project.id}`;
  const [hasApiKey, trace, look] = await Promise.all([
    done ? true : hasUsableApiKey(project.id),
    done
      ? loadOrFallback({
          operation: "onboarding_trace_preview",
          distinctId,
          fallback: null,
          load: () => firstTraceRead(project.id),
        })
      : null,
    done
      ? loadOrFallback({
          operation: "onboarding_first_look",
          distinctId,
          fallback: null,
          load: () => readFirstLook(project.id),
        })
      : null,
  ]);
  const setup = (
    <TracesSetup
      projectId={project.id}
      projectName={project.name}
      serviceName={project.slug}
      ratelUrl={ratelUrl}
      ingestUrl={ingestUrl}
      importHref={composition.backfillState ? flowStepHref(project.id, "backfill") : null}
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
  );
  // A test trace proves the address and the key, and connects nothing: the ways in stay, under
  // the note that it arrived.
  if (done && trace?.test) {
    return (
      <StepPanelFrame step={{ ...step, state: "todo" }}>
        <div className="flex flex-col gap-5">
          <p className="flex items-start gap-2 text-ui text-fg-muted">
            <CircleCheck
              aria-hidden
              strokeWidth={1.75}
              className="mt-px size-4 shrink-0 text-success"
            />
            Test trace in. Now connect your agent.
          </p>
          {setup}
        </div>
      </StepPanelFrame>
    );
  }
  return (
    <StepPanelFrame
      step={step}
      done="Your first trace is in."
      donePreview={
        trace ? (
          <div className="flex flex-col gap-5">
            {trace.timeline ? (
              <RunTimeline timeline={trace.timeline} compact summary={false} />
            ) : null}
            <TraceCheckList
              items={trace.check}
              look={look}
              healthHref={`${projectRoot(project.id)}/health`}
            />
          </div>
        ) : null
      }
    >
      <div className="flex flex-col gap-5">
        {setup}
        <TracesWait projectId={project.id} nextHref={nextHref} />
      </div>
    </StepPanelFrame>
  );
}
