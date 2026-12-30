"use client";

import { cn } from "@ratel/design-system/cn";
import { Hero } from "@/components/console/agent/evidence/deck/frame";
import { timeGrid } from "@/lib/console/onboarding/time-grid";
import { formatDuration, formatMoney } from "@/lib/synthesis/traces/v2/format";
import type { CardEvidenceData } from "@/lib/views/home/card-evidence";

type Run = Extract<CardEvidenceData, { kind: "run" }>;

/** The bars that show: the run and its first steps. */
const LEGS = 5;

/**
 * The first run on the page: its time as the main number, then the run and its steps as bars on one
 * grid of time. The accent is on the slowest step, and on nothing else.
 */
export function FirstRunLegs({ data: { run, steps, moreSteps, slowest } }: { data: Run }) {
  const shown = steps.slice(0, LEGS);
  const rest = steps.length - shown.length + moreSteps;
  const grid = timeGrid(run.durationMs);
  const inner = steps.filter(({ depth }) => depth > 0).length + moreSteps;
  const state = run.failed
    ? "Failed"
    : run.incomplete
      ? "Not ended yet"
      : [
          `${inner} ${inner === 1 ? "step" : "steps"}`,
          run.errors > 0 ? `${run.errors} failed` : null,
          run.costUsd ? formatMoney(run.costUsd) : null,
        ]
          .filter(Boolean)
          .join(", ");
  return (
    <div className="flex flex-1 flex-col gap-8">
      <Hero
        figure={formatDuration(run.durationMs)}
        what={<span className="line-clamp-2 [overflow-wrap:anywhere]">{run.title}</span>}
        detail={<span className={cn(run.failed && "text-danger")}>{state}</span>}
      />
      <div className="relative">
        <div aria-hidden className="absolute inset-0">
          {grid.map((time, at) => {
            const left = run.durationMs > 0 ? (time / run.durationMs) * 100 : 0;
            // A line near the end has its label before it.
            const late = left > 88;
            return (
              <span
                key={time}
                className="absolute inset-y-0 border-l border-line-strong"
                style={{ left: `${left}%` }}
              >
                <span
                  className={cn(
                    "absolute bottom-0 text-xs leading-4 whitespace-nowrap text-fg-subtle tabular-nums",
                    late ? "right-2" : "left-2",
                  )}
                >
                  {at === 0 ? "0" : formatDuration(time)}
                </span>
              </span>
            );
          })}
        </div>
        <ol aria-label="Steps of the run" className="relative grid gap-6 pt-4 pb-11">
          {shown.map((step) => {
            const left = Math.min(99, Math.max(0, step.offsetRatio * 100));
            const width = Math.min(100 - left, Math.max(0, step.durationRatio * 100));
            const slow = step.name === slowest?.name && step.durationMs === slowest.durationMs;
            // The words start at the bar, and before it when there is no room to its right.
            const end = left > 55 && width < 40;
            return (
              <li key={step.id} data-step-failed={step.failed} className="min-w-0">
                <p
                  className={cn(
                    "flex items-baseline gap-2.5 text-sm leading-5 text-fg-subtle tabular-nums",
                    end && "justify-end",
                  )}
                  style={
                    end ? { paddingRight: `${100 - left - width}%` } : { paddingLeft: `${left}%` }
                  }
                >
                  <span
                    className={cn(
                      "min-w-0 truncate text-fg",
                      step.depth === 0
                        ? "font-sans text-[15px] font-semibold"
                        : "font-mono font-medium",
                    )}
                    title={step.name}
                  >
                    {step.name}
                  </span>
                  <span className={cn("shrink-0", step.failed && "font-medium text-danger")}>
                    {step.failed ? "Failed, " : null}
                    {formatDuration(step.durationMs)}
                  </span>
                </p>
                <span
                  aria-hidden
                  className={cn(
                    "mt-[7px] block h-3.5 rounded-r-[4px]",
                    step.failed
                      ? "bg-danger"
                      : step.depth === 0
                        ? "bg-fg-muted"
                        : slow
                          ? "bg-accent-mark"
                          : "bg-mark",
                  )}
                  style={{ marginLeft: `${left}%`, width: `max(3px, ${width}%)` }}
                />
              </li>
            );
          })}
        </ol>
      </div>
      {rest > 0 ? (
        <p className="-mt-4 text-ui text-fg-subtle tabular-nums">
          and {rest} more {rest === 1 ? "step" : "steps"}
        </p>
      ) : null}
      {slowest && run.durationMs > 0 && slowest.durationMs <= run.durationMs ? (
        <p className="text-[15px] leading-[23px] tracking-[-0.012em] text-fg">
          <span className="font-mono [overflow-wrap:anywhere]">{slowest.name}</span> took{" "}
          {Math.round((slowest.durationMs / run.durationMs) * 100)}% of this run.
        </p>
      ) : null}
    </div>
  );
}
