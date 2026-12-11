"use client";

import { buttonVariants } from "@ratel/design-system/button-variants";
import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useOptimistic, useState, useTransition } from "react";
import { skipOnboardingStepAction } from "@/app/onboarding/actions";
import type { OnboardingStepId, StepState } from "@/lib/console/onboarding/flow/steps";

/**
 * Under a step, one row: Back on the left, to the step before; on the right the way on: skip a
 * step to do (it moves to the next one), undo a skip, or continue once the step is done or
 * running. The close button leaves for the dashboard. A skip goes through `skipOnboardingStepAction`,
 * as `onboarding_skip_step` does over MCP.
 */
export function StepActions({
  projectId,
  step,
  state,
  skippable,
  skipReason,
  prevHref = null,
  nextHref,
  dashboardHref,
}: {
  projectId: string;
  step: OnboardingStepId;
  state: StepState;
  skippable: boolean;
  /** Why a person would skip this step (`SKIP_REASON`): then a box asks, and skips in place. */
  skipReason?: string;
  /** The step before this one, or null on the first. */
  prevHref?: string | null;
  /** The step after this one, or null on the last. */
  nextHref: string | null;
  dashboardHref: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // The box ticks at once; the step folds when the page reads the skip.
  const [ticked, setTicked] = useOptimistic(state === "skipped");

  function setSkipped(skipped: boolean, stay = false) {
    setError(null);
    startTransition(async () => {
      if (stay) setTicked(skipped);
      const result = await skipOnboardingStepAction(projectId, step, skipped);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (skipped && nextHref && !stay) router.push(nextHref);
      else router.refresh();
    });
  }

  const forward = nextHref ?? dashboardHref;
  const boxed = skipReason !== undefined && skippable && (state === "todo" || state === "skipped");
  return (
    <div className="flex flex-col gap-4">
      {boxed ? (
        <label className="flex cursor-pointer items-center gap-2.5 self-start text-ui text-fg-muted">
          <input
            type="checkbox"
            checked={ticked}
            onChange={(event) => setSkipped(event.currentTarget.checked, true)}
            className="size-4 cursor-pointer accent-[var(--color-accent)]"
          />
          {skipReason}
        </label>
      ) : null}
      <div className="flex items-center justify-between gap-5">
        {prevHref ? (
          <Link
            href={prevHref}
            className="-ml-1 inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-ui text-fg-subtle transition-colors duration-120 hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
          >
            <ChevronLeft aria-hidden className="size-4" />
            Back
          </Link>
        ) : (
          <span />
        )}
        <div className="flex flex-wrap items-center justify-end gap-5">
          {state === "todo" && skippable && !boxed ? (
            <QuietButton pending={pending} onClick={() => setSkipped(true)}>
              {pending ? "Skipping…" : nextHref ? "Skip for now" : "Skip"}
            </QuietButton>
          ) : null}
          {state === "skipped" && !boxed ? (
            <QuietButton pending={pending} onClick={() => setSkipped(false)}>
              {pending ? "Undoing…" : "Undo skip"}
            </QuietButton>
          ) : null}
          {state === "done" || state === "running" || state === "skipped" ? (
            <Link href={forward} className={buttonVariants({ variant: "primary" })}>
              {nextHref ? "Continue" : "Finish"}
            </Link>
          ) : null}
        </div>
      </div>
      {error ? (
        <p role="alert" className="text-ui text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** A text button: the way on that does not compete with the step's own action. */
function QuietButton({
  children,
  pending,
  onClick,
}: {
  children: ReactNode;
  pending: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-busy={pending || undefined}
      className="text-ui text-fg-subtle underline-offset-4 transition-colors duration-120 hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none aria-busy:opacity-60"
    >
      {children}
    </button>
  );
}
