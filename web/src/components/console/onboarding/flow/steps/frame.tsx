import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { CircleCheck, CircleDashed, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { SKIP_REASON, STEP_GUIDANCE } from "@/lib/console/onboarding/flow/guidance";
import type { StepPanelProps } from "./types";

/** What a skipped step says in place of its how-to. A running step says it in the flow's pill. */
const SKIPPED_NOTE = "Skipped.";

/**
 * The common layout of a step: its title, what it is for, the panel's own content, and, while the
 * step is to do there, a link to the console page where it is done. A done step links nowhere: the
 * flow goes on under the card. A skipped step keeps only its title and what it is for
 * (and a note, unless its box already says why): the way on is under it.
 */
export function StepPanelFrame({
  step,
  description,
  done,
  children,
  link,
  mark,
  donePreview,
}: {
  step: StepPanelProps["step"];
  /** Above the title: what the step connects (`ConnectionMark`). */
  mark?: ReactNode;
  /** One or two sentences: what this step gets the person. */
  description: ReactNode;
  /** What a done step says instead of its how-to; the how-to shows when absent. */
  done?: ReactNode;
  /** Under a done step's note: what the step brought, shown in place (the first trace's run). */
  donePreview?: ReactNode;
  children?: ReactNode;
  /** The console page where the step is done, as a button, while it is to do. */
  link?: { label: string; href: string };
}) {
  const isDone = step.state === "done";
  const skipped = step.state === "skipped";
  return (
    <section aria-labelledby={`step-${step.id}`} className="flex flex-col gap-4">
      {mark ? <div className="mb-2">{mark}</div> : null}
      <header className="space-y-2">
        <h1
          id={`step-${step.id}`}
          className="font-display text-2xl font-semibold tracking-tight text-balance text-fg"
        >
          {STEP_GUIDANCE[step.id].title}
        </h1>
        <p className="text-pretty text-sm text-fg-subtle">{description}</p>
      </header>
      {skipped && !SKIP_REASON[step.id] ? <Note icon={CircleDashed}>{SKIPPED_NOTE}</Note> : null}
      {isDone && done ? (
        <Note icon={CircleCheck} tone="success">
          {done}
        </Note>
      ) : null}
      {isDone && done ? donePreview : null}
      {(isDone && done) || skipped ? null : children}
      {link && !skipped && !isDone ? (
        <Link
          href={link.href}
          className={cn(
            buttonVariants({ variant: isDone ? "secondary" : "primary" }),
            "self-start",
          )}
        >
          {link.label}
        </Link>
      ) : null}
    </section>
  );
}

/** A step's state in one quiet line: the step is already one surface, so no box. */
function Note({
  icon: Icon,
  tone,
  children,
}: {
  icon: LucideIcon;
  tone?: "success";
  children: ReactNode;
}) {
  return (
    <p className="flex items-start gap-2 text-ui text-fg-muted">
      <Icon
        aria-hidden
        strokeWidth={1.75}
        className={cn(
          "mt-px size-4 shrink-0",
          tone === "success" ? "text-success" : "text-fg-subtle",
        )}
      />
      <span className="min-w-0">{children}</span>
    </p>
  );
}
