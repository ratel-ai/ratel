"use client";

import { cn } from "@ratel/design-system/cn";
import Link from "next/link";
import type { CSSProperties } from "react";
import { formatDuration, formatMoney } from "@/lib/synthesis/traces/v2/format";
import type { CardEvidenceData, EvidenceRun, EvidenceStep } from "@/lib/views/home/card-evidence";
import { traceHref } from "@/lib/views/scorers/paths";
import { Hero } from "./frame";
import { useRowsThatFit } from "./useRowsThatFit";

/** The evidence that is one run, with its steps on its own time, and the evidence that is some runs. */

type Run = Extract<CardEvidenceData, { kind: "run" }>;

/** The least height of a run in a list, in px, and how many show in a narrow place. */
const RUN_ROW = 48;
const RUNS_NARROW = 6;

const STEP_GRID =
  "grid grid-cols-[34%_minmax(0,1fr)_3.75rem] gap-x-3 @min-[540px]/evidence:grid-cols-[29%_minmax(0,1fr)_4.25rem] @min-[540px]/evidence:gap-x-6";

export function RunEvidence({ data: { run, steps, moreSteps, slowest } }: { data: Run }) {
  const shown = stepsUnder(steps);
  const share = slowest && run.durationMs > 0 ? slowest.durationMs / run.durationMs : 0;
  const told = slowest && share > 0 && share <= 1;
  const state = [stateWords(run), run.costUsd === null ? null : formatMoney(run.costUsd)]
    .filter(Boolean)
    .join(", ");
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6">
      <Hero
        figure={formatDuration(run.durationMs)}
        what={
          told ? (
            <>
              <span className="font-mono [overflow-wrap:anywhere]">{slowest.name}</span> took{" "}
              {Math.round(share * 100)}% of it
            </>
          ) : (
            state
          )
        }
        detail={told ? <span className={cn(run.failed && "text-danger")}>{state}</span> : null}
      />
      <div
        className="flex min-h-0 flex-col @min-[540px]/evidence:max-h-[calc(28px+var(--rows)*76px)] @min-[540px]/evidence:grow"
        style={{ "--rows": shown.length } as CSSProperties}
      >
        {/* The end of the run: a thin line over all the rows, under its time. */}
        <div aria-hidden className={cn("relative h-7 shrink-0", STEP_GRID)}>
          <span className="relative col-start-2">
            <span className="absolute top-0 right-0 translate-x-1/2 text-xs leading-5 font-medium whitespace-nowrap text-fg tabular-nums">
              {formatDuration(run.durationMs)}
            </span>
          </span>
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div aria-hidden className={cn("pointer-events-none absolute inset-0", STEP_GRID)}>
            <span className="col-start-2 -mt-1.5 border-r border-fg/45" />
          </div>
          <ol
            aria-label="Steps of the run"
            className="flex min-h-0 flex-1 flex-col divide-y divide-line"
          >
            {shown.map((step) => (
              <Step
                key={step.id}
                step={step}
                slowest={step.name === slowest?.name && step.durationMs === slowest.durationMs}
              />
            ))}
          </ol>
        </div>
      </div>
      {moreSteps > 0 ? (
        <p className="-mt-3 shrink-0 text-ui text-fg-subtle tabular-nums">
          and {moreSteps} more {moreSteps === 1 ? "step" : "steps"}
        </p>
      ) : null}
    </div>
  );
}

function Step({ step, slowest }: { step: EvidenceStep; slowest: boolean }) {
  const left = Math.min(100, Math.max(0, step.offsetRatio * 100));
  const width = Math.min(100 - left, Math.max(0, step.durationRatio * 100));
  return (
    <li
      className={cn("min-h-11 flex-1 items-center text-ui", STEP_GRID)}
      data-step-failed={step.failed}
    >
      <span
        className={cn("truncate font-mono", step.failed ? "text-danger" : "text-fg-muted")}
        // The run itself is not a row: its steps start at the edge.
        style={{ paddingLeft: Math.min(Math.max(0, step.depth - 1), 3) * 10 }}
        title={step.name}
      >
        {step.name}
      </span>
      <span aria-hidden className="relative h-2.5">
        <span
          className={cn(
            "absolute inset-y-0 rounded-r-[4px]",
            step.failed ? "bg-danger" : slowest ? "bg-fg" : "bg-mark",
          )}
          style={{ left: `${left}%`, width: `max(3px, ${width}%)` }}
        />
      </span>
      <span className="text-right leading-4 text-fg-subtle tabular-nums">
        {step.failed ? <span className="block font-medium text-danger">Failed</span> : null}
        {formatDuration(step.durationMs)}
      </span>
    </li>
  );
}

export function RunsEvidence({
  projectId,
  runs,
}: {
  projectId: string;
  runs: readonly EvidenceRun[];
}) {
  const { ref, fits } = useRowsThatFit<HTMLDivElement>(RUN_ROW);
  const room = fits ?? RUNS_NARROW;
  // The last row says how many more there are.
  const shown = runs.slice(0, runs.length > room ? Math.max(1, room - 1) : room);
  const longest = Math.max(1, ...runs.map(({ durationMs }) => durationMs));
  const rest = runs.length - shown.length;
  return (
    <div ref={ref} className="-mt-2 min-h-0 flex-1">
      <ul
        aria-label="Runs"
        className="flex flex-col divide-y divide-line @min-[540px]/evidence:h-full @min-[540px]/evidence:max-h-[calc(var(--rows)*76px)]"
        style={{ "--rows": shown.length + (rest > 0 ? 1 : 0) } as CSSProperties}
      >
        {shown.map((run) => (
          <li key={run.traceId} className="flex min-h-12 flex-1">
            <Link
              href={traceHref(projectId, run.traceId)}
              className="group grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-4 gap-y-1.5 rounded-sm py-2 text-ui outline-none focus-visible:ring-2 focus-visible:ring-focus @min-[540px]/evidence:grid-cols-[minmax(0,36%)_minmax(0,1fr)_5.25rem_3.75rem_4rem] @min-[540px]/evidence:gap-x-5"
            >
              <span
                className="truncate text-[15px] leading-5 tracking-[-0.012em] text-fg group-hover:underline"
                title={run.title}
              >
                {run.title}
              </span>
              <span
                aria-hidden
                className="order-last col-span-full h-2 @min-[540px]/evidence:order-none @min-[540px]/evidence:col-span-1 @min-[540px]/evidence:h-2.5"
              >
                <span
                  className={cn(
                    "block h-full min-w-[3px] rounded-r-[4px]",
                    run.failed ? "bg-danger" : "bg-mark",
                  )}
                  style={{ width: `${(run.durationMs / longest) * 100}%` }}
                />
              </span>
              <span
                className={cn(
                  "whitespace-nowrap",
                  run.failed ? "font-medium text-danger" : "text-fg-subtle",
                )}
              >
                {stateWords(run)}
              </span>
              <span className="text-right font-medium whitespace-nowrap text-fg tabular-nums">
                {formatDuration(run.durationMs)}
              </span>
              <span className="text-right whitespace-nowrap text-fg-subtle tabular-nums @max-[540px]/evidence:hidden">
                {run.costUsd === null ? "Unpriced" : formatMoney(run.costUsd)}
              </span>
            </Link>
          </li>
        ))}
        {rest > 0 ? (
          <li className="flex min-h-12 flex-1 items-center text-ui text-fg-subtle tabular-nums">
            and {rest} more {rest === 1 ? "run" : "runs"}
          </li>
        ) : null}
      </ul>
    </div>
  );
}

/** The steps without the run itself, which is as long as all of them; the run when it has none. */
function stepsUnder(steps: readonly EvidenceStep[]): readonly EvidenceStep[] {
  const inner = steps.filter(({ depth }) => depth > 0);
  return inner.length > 0 && steps.length - inner.length === 1 ? inner : steps;
}

function stateWords(run: EvidenceRun): string {
  if (run.failed) return "Failed";
  if (run.incomplete) return "Not ended";
  if (run.errors > 0) return `${run.errors} ${run.errors === 1 ? "error" : "errors"}`;
  return "Completed";
}
