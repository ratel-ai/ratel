import { DotMeter } from "@ratel/design-system/dot-matrix";
import { Timer } from "lucide-react";
import { StepPin } from "@/components/console/run-steps/StepPin";
import { CORRECTION_ICONS, KindIcon } from "@/components/console/tasks/kind-icons";
import type { RunStepView } from "@/lib/views/run-steps/model";
import { formatCount, formatMs, formatShare } from "@/lib/views/tasks/format";

/**
 * One sequence's steps in order, as the Tasks page draws a task's: pins joined by a line, and under
 * each its fail meter, its retries and its typical time. No boxes: the line carries the order.
 */
export function RunStepsStrip({ steps }: { steps: readonly RunStepView[] }) {
  return (
    <div className="overflow-x-auto pb-1">
      <ol aria-label="Steps, in order" className="flex min-w-max">
        {positioned(steps).map(({ step, id, last }) => (
          <li key={id} className="flex w-52 shrink-0 flex-col gap-2">
            <div className="flex items-center">
              <StepPin step={step} />
              {!last ? <span aria-hidden className="mx-2 h-px min-w-4 flex-1 bg-chart-1" /> : null}
            </div>
            <StepFacts step={step} />
          </li>
        ))}
      </ol>
    </div>
  );
}

function StepFacts({ step }: { step: RunStepView }) {
  const share = step.failureShare ?? 0;
  return (
    <dl className="flex flex-col gap-1 pr-4 text-xs text-fg-muted">
      <div className="flex items-center gap-2">
        <dt className="sr-only">Fails</dt>
        <dd className="flex items-center gap-2">
          <DotMeter
            value={share}
            cells={10}
            tone={step.failures > 0 ? "danger" : "neutral"}
            label={`Fails ${formatShare(share)} of its calls`}
          />
          <span>
            <span className="text-fg tabular-nums">{formatShare(share)}</span> fail
          </span>
        </dd>
      </div>
      <div className="flex items-center gap-3">
        <dt className="sr-only">Retries</dt>
        <dd className="inline-flex items-center gap-1">
          <KindIcon icon={CORRECTION_ICONS.retry_after_error} />
          <span className="text-fg tabular-nums">{formatCount(step.retries)}</span>
        </dd>
        <dt className="sr-only">Typical time</dt>
        <dd className="inline-flex items-center gap-1">
          <KindIcon icon={Timer} />
          <span className="text-fg tabular-nums">{formatMs(step.medianMs)}</span>
          {step.ownMs !== null ? (
            <span title="Its own time, less the steps inside it">
              · own <span className="text-fg tabular-nums">{formatMs(step.ownMs)}</span>
            </span>
          ) : null}
        </dd>
      </div>
    </dl>
  );
}

/** A sequence may hold the same step twice (claude, then task_get, then claude): its place makes it one. */
export function positioned<T extends { key: string }>(
  steps: readonly T[],
): { step: T; id: string; first: boolean; last: boolean }[] {
  return steps.map((step, place) => ({
    step,
    id: `${place}:${step.key}`,
    first: place === 0,
    last: place === steps.length - 1,
  }));
}
