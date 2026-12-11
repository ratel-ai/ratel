import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Callout } from "@ratel/design-system/states";
import Link from "next/link";
import type { ReactNode } from "react";
import { STEP_GUIDANCE } from "@/lib/console/onboarding/flow/guidance";
import type { StepPanelProps } from "./types";

/** What a step in each state tells the person, above the panel's own content. */
const STATE_NOTE = {
  running:
    "Ratel is working on it in the background. Move on: the result is here when you come back.",
  skipped: "You skipped this step. You can still do it now, or undo the skip below.",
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
      <header className="space-y-1.5">
        <h2
          id={`step-${step.id}`}
          className="font-display text-xl font-semibold tracking-tight text-fg"
        >
          {STEP_GUIDANCE[step.id].title}
        </h2>
        <p className="text-pretty text-sm text-fg-subtle">{description}</p>
      </header>
      {step.state === "running" ? <Callout tone="info">{STATE_NOTE.running}</Callout> : null}
      {step.state === "skipped" ? <Callout tone="info">{STATE_NOTE.skipped}</Callout> : null}
      {isDone && done ? <Callout tone="success">{done}</Callout> : null}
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
