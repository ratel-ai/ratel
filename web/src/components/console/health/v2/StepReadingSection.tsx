import { buttonVariants } from "@ratel/design-system/button-variants";
import { Section } from "@ratel/design-system/section";
import { ArrowRight, CircleCheck } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { NounTitle } from "@/components/console/health/v2/NounTitle";
import { StepPin } from "@/components/console/run-steps/StepPin";
import { coverageRuns, type ReadingCoverage } from "@/lib/readings/trace-signals/coverage";
import type { HealthTile } from "@/lib/readings/trace-signals/view";
import type { StepReading } from "@/lib/views/run-steps/step-reading";
import type { RunStepView } from "@/lib/views/run-steps/step-view";
import { formatCount, formatMs, formatShare, plural } from "@/lib/views/tasks/format";

/**
 * Agent health of a project whose runs call no tool (`toollessRunHealth`): how many runs
 * completed, then the steps that fail and the steps that take the longest, where a project with
 * tools has its tool figures. Tasks › By steps has every step. The MCP App view draws it too.
 */
export function StepReadingSection({
  reading,
  completed,
  coverage = null,
}: {
  /** Null when the last reading stored no steps. */
  reading: StepReading | null;
  /** The Completed tile of the window. */
  completed: Pick<HealthTile, "value" | "sub"> | null;
  /** The score's coverage: while it is low, the steps name the same runs as their total. */
  coverage?: ReadingCoverage | null;
}) {
  return (
    <Section
      title={<NounTitle noun="task">Runs and their steps</NounTitle>}
      description="These runs call no tool, so their steps show where they fail and where the time goes."
      actions={
        reading && reading.stepCount > 0 ? (
          <Link
            href={reading.href}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
            data-health-all-steps=""
          >
            See every step
            <ArrowRight aria-hidden />
          </Link>
        ) : null
      }
    >
      <div
        className="flex flex-col gap-4 rounded-lg border border-line p-4"
        data-health-step-reading={reading?.stepCount ?? "none"}
      >
        {completed && completed.value !== null ? (
          <p className="text-ui text-fg-muted" data-health-completed={completed.value}>
            <span className="mr-2 text-xl font-semibold text-fg tabular-nums">
              {formatShare(completed.value)}
            </span>
            {completed.sub}
          </p>
        ) : null}
        <Steps reading={reading} coverage={coverage} />
      </div>
    </Section>
  );
}

/**
 * What the steps were read from. Beside a score that says how few runs it read, the steps of a
 * busy window give their own share of the same runs: they come from the spans, not the score's runs.
 */
function stepsBasis(reading: StepReading, coverage: ReadingCoverage | null): string {
  if (
    reading.truncated &&
    coverage?.low &&
    // The steps name the days that hold runs, inside the reading's window.
    coverage.windowDays >= reading.windowDays &&
    reading.runs <= coverage.runsInWindow
  )
    return `Steps of the newest ${coverageRuns({ ...coverage, runsRead: reading.runs })}.`;
  return `Steps of ${plural(reading.runs, "trace", "traces")} in the last ${plural(reading.windowDays, "day", "days")}.${
    reading.truncated ? " Only the newest spans of this busy window were read." : ""
  }`;
}

function Steps({
  reading,
  coverage,
}: {
  reading: StepReading | null;
  coverage: ReadingCoverage | null;
}) {
  if (!reading)
    return <Note>The last reading stored no steps. They show up after the next one.</Note>;
  if (reading.stepCount === 0)
    return <Note>The traces hold these runs alone, with no step inside them.</Note>;
  return (
    <>
      <div className="grid gap-x-8 gap-y-4 lg:grid-cols-2">
        {reading.failed.length > 0 ? (
          <StepList title="Failed steps" steps={reading.failed}>
            {(step) => (
              <>
                <Quiet>{`${formatCount(step.failures)} of ${plural(step.calls, "call", "calls")}`}</Quiet>
                <span className="w-14 text-right font-medium text-danger tabular-nums">
                  {formatShare(step.failureShare)}
                </span>
              </>
            )}
          </StepList>
        ) : (
          <div className="flex flex-col gap-1.5" data-health-steps="failed">
            <h3 className="text-xs font-medium text-fg-muted">Failed steps</h3>
            <p className="flex items-center gap-2 text-ui text-fg">
              <CircleCheck aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-success" />
              No step inside these runs failed.
            </p>
          </div>
        )}
        {reading.slow.length > 0 ? (
          <StepList title="Slowest steps, by their own time" steps={reading.slow}>
            {(step) => (
              <>
                <Quiet>{plural(step.calls, "call", "calls")}</Quiet>
                <span className="w-20 text-right font-medium text-fg tabular-nums">
                  {formatMs(step.ownMs ?? step.medianMs)}
                </span>
              </>
            )}
          </StepList>
        ) : null}
      </div>
      <p className="text-xs text-fg-subtle">{stepsBasis(reading, coverage)}</p>
    </>
  );
}

function StepList({
  title,
  steps,
  children,
}: {
  title: string;
  steps: readonly RunStepView[];
  children: (step: RunStepView) => ReactNode;
}) {
  return (
    <div
      className="flex min-w-0 flex-col gap-1.5"
      data-health-steps={title.startsWith("Failed") ? "failed" : "slow"}
    >
      <h3 className="text-xs font-medium text-fg-muted">{title}</h3>
      <ul className="flex flex-col gap-1">
        {steps.map((step) => (
          <li key={step.key} className="flex items-center gap-3 text-ui">
            <span className="flex min-w-0 flex-1">
              <StepPin step={step} className="shrink" />
            </span>
            {children(step)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return <span className="shrink-0 text-fg-muted tabular-nums">{children}</span>;
}

function Note({ children }: { children: ReactNode }) {
  return <p className="text-ui text-fg-muted">{children}</p>;
}
