"use client";

import { buttonVariants } from "@ratel/design-system/button-variants";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState, useTransition } from "react";
import { skipOnboardingStepAction } from "@/app/onboarding/actions";
import type { OnboardingStepId, StepState } from "@/lib/console/onboarding/flow/steps";

/**
 * Under a step, one quiet way on: skip a step to do (it moves to the next one), undo a skip, or
 * continue once the step is done or running. The arrows under the card move without skipping,
 * and the close button leaves for the dashboard. A skip goes through `skipOnboardingStepAction`,
 * as `onboarding_skip_step` does over MCP.
 */
export function StepActions({
  projectId,
  step,
  state,
  skippable,
  nextHref,
  dashboardHref,
}: {
  projectId: string;
  step: OnboardingStepId;
  state: StepState;
  skippable: boolean;
  /** The step after this one, or null on the last. */
  nextHref: string | null;
  dashboardHref: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function setSkipped(skipped: boolean) {
    setError(null);
    startTransition(async () => {
      const result = await skipOnboardingStepAction(projectId, step, skipped);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (skipped && nextHref) router.push(nextHref);
      else router.refresh();
    });
  }

  const forward = nextHref ?? dashboardHref;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-5">
        {state === "done" || state === "running" ? (
          <Link href={forward} className={buttonVariants({ variant: "primary" })}>
            {nextHref ? "Continue" : "Finish"}
          </Link>
        ) : null}
        {state === "todo" && skippable ? (
          <QuietButton pending={pending} onClick={() => setSkipped(true)}>
            {pending ? "Skipping…" : nextHref ? "Skip for now" : "Skip"}
          </QuietButton>
        ) : null}
        {state === "skipped" ? (
          <QuietButton pending={pending} onClick={() => setSkipped(false)}>
            {pending ? "Undoing…" : "Undo skip"}
          </QuietButton>
        ) : null}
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
      className="self-start text-ui text-fg-subtle underline-offset-4 transition-colors duration-120 hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none aria-busy:opacity-60"
    >
      {children}
    </button>
  );
}
