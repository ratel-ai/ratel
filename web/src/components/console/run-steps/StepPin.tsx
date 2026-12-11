import { cn } from "@ratel/design-system/cn";
import { KIND_DOT } from "@/components/console/traces/kind";
import type { RunStepView } from "@/lib/views/run-steps/step-view";

/** Rare steps folded together read in the quietest dot. */
const OTHER_DOT = "bg-fg-faint";

/**
 * A step as a pin: its kind as the dot Traces gives that kind (the color follows the kind
 * everywhere), its name in mono. The kind's word is in the pin's title and for screen readers.
 */
export function StepPin({
  step,
  className,
}: {
  step: Pick<RunStepView, "kind" | "kindLabel" | "label">;
  className?: string;
}) {
  const dot = step.kind === "other" ? OTHER_DOT : KIND_DOT[step.kind];
  return (
    <span
      className={cn(
        "inline-flex h-6 min-w-0 max-w-56 shrink-0 items-center gap-1.5 rounded-md border border-line bg-raised px-1.5 font-mono text-xs text-fg-muted",
        className,
      )}
    >
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dot)} />
      <span className="sr-only">{step.kindLabel}: </span>
      <span className="min-w-0 truncate text-fg">{step.label}</span>
    </span>
  );
}
