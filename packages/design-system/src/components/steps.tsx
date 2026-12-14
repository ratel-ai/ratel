import { Check, Minus, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../cn";
import { Spinner } from "./spinner";

/** `running`: background work will finish it. `skipped`: the person chose not to do it. */
export type StepState = "done" | "current" | "todo" | "problem" | "running" | "skipped";

export type Step = {
  id: string;
  title: ReactNode;
  /** One or two sentences: what this step is, or what is wrong with it. */
  description?: ReactNode;
  state: StepState;
  /** A snippet or a link under the description. */
  children?: ReactNode;
  /** The step on screen, in a list that walks them one at a time (`aria-current="step"`). */
  selected?: boolean;
};

const STATE_WORD: Record<StepState, string> = {
  done: "Done",
  current: "Next",
  todo: "Waiting",
  problem: "Needs a change",
  running: "Running",
  skipped: "Skipped",
};

/**
 * A short, numbered checklist (first-run and setup states). Visible, never
 * folded away: a page with nothing to show yet shows how it fills instead.
 * Each step says its state in a word as well as a mark.
 */
export function Steps({
  steps,
  label,
  density = "default",
  className,
}: {
  steps: readonly Step[];
  label: string;
  /** `compact`: tighter rows, for a stepper beside a page or a checklist in a card. */
  density?: "default" | "compact";
  className?: string;
}) {
  const compact = density === "compact";
  return (
    <ol aria-label={label} className={cn("flex flex-col", className)}>
      {steps.map((step, index) => (
        <li
          key={step.id}
          data-state={step.state}
          aria-current={step.selected ? "step" : undefined}
          className={cn(
            "relative flex gap-3",
            compact ? "rounded-md px-2 py-1.5" : "pb-6 last:pb-0",
            step.selected && "bg-hover",
          )}
        >
          {index < steps.length - 1 ? (
            <span
              aria-hidden
              className={cn(
                "absolute w-px bg-line",
                compact ? "top-[30px] -bottom-1.5 left-[19px]" : "top-7 bottom-1 left-[11px]",
              )}
            />
          ) : null}
          <span
            aria-hidden
            className={cn(
              "relative inline-flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium tabular-nums",
              step.state === "done" && "border-transparent bg-success-subtle text-success",
              step.state === "problem" && "border-transparent bg-warning-subtle text-warning",
              step.state === "current" && "border-line-active bg-raised text-fg",
              step.state === "todo" && "border-line bg-app text-fg-subtle",
              step.state === "running" && "border-transparent bg-info-subtle text-info",
              step.state === "skipped" && "border-line bg-app text-fg-faint",
            )}
          >
            {step.state === "done" ? (
              <Check className="size-3.5" strokeWidth={2} />
            ) : step.state === "problem" ? (
              <TriangleAlert className="size-3.5" strokeWidth={2} />
            ) : step.state === "running" ? (
              <Spinner className="size-3" />
            ) : step.state === "skipped" ? (
              <Minus className="size-3.5" strokeWidth={2} />
            ) : (
              index + 1
            )}
          </span>
          <div className="min-w-0 flex-1 pt-0.5">
            {/* Compact: the word under the title, so a narrow column never wraps the title beside it. */}
            <div className={compact ? "flex flex-col" : "flex items-baseline gap-2"}>
              <p
                className={cn(
                  "text-sm font-medium",
                  step.state === "todo" || step.state === "skipped" ? "text-fg-muted" : "text-fg",
                )}
              >
                {step.title}
              </p>
              <span
                className={cn(
                  "text-xs",
                  step.state === "problem" ? "text-warning" : "text-fg-subtle",
                )}
              >
                {STATE_WORD[step.state]}
              </span>
            </div>
            {step.description ? (
              <p className="mt-0.5 max-w-2xl text-ui text-fg-muted">{step.description}</p>
            ) : null}
            {step.children ? <div className="mt-3">{step.children}</div> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
