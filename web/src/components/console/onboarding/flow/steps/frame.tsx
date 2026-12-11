import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { CircleCheck, CircleDashed, Clock3, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { STEP_GUIDANCE } from "@/lib/console/onboarding/flow/guidance";
import type { StepPanelProps } from "./types";

/** What a step in each state tells the person, above the panel's own content. */
const STATE_NOTE = {
  running: "Running in the background. You can move on.",
  skipped: "Skipped. You can still do it, or undo the skip.",
} as const;

/**
 * The common layout of a step: its title, what it is for, a note for a running or skipped step,
 * the panel's own content, and a link to the console page where the step lives.
 */
export function StepPanelFrame({
  step,
  description,
  done,
  children,
  link,
}: {
  step: StepPanelProps["step"];
  /** One or two sentences: what this step gets the person. */
  description: ReactNode;
  /** What a done step says instead of its how-to; the how-to shows when absent. */
  done?: ReactNode;
  children?: ReactNode;
  /** The console page for this step, as a button: its label and address. */
  link?: { label: string; href: string };
}) {
  const isDone = step.state === "done";
  return (
    <section aria-labelledby={`step-${step.id}`} className="flex flex-col gap-4">
      <header className="space-y-2">
        <h1
          id={`step-${step.id}`}
          className="font-display text-2xl font-bold tracking-tight text-balance text-fg"
        >
          {STEP_GUIDANCE[step.id].title}
        </h1>
        <p className="text-pretty text-sm text-fg-subtle">{description}</p>
      </header>
      {step.state === "running" ? <Note icon={Clock3}>{STATE_NOTE.running}</Note> : null}
      {step.state === "skipped" ? <Note icon={CircleDashed}>{STATE_NOTE.skipped}</Note> : null}
      {isDone && done ? (
        <Note icon={CircleCheck} tone="success">
          {done}
        </Note>
      ) : null}
      {isDone && done ? null : children}
      {link ? (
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
          "mt-0.5 size-4 shrink-0",
          tone === "success" ? "text-success" : "text-fg-subtle",
        )}
      />
      <span className="min-w-0">{children}</span>
    </p>
  );
}
