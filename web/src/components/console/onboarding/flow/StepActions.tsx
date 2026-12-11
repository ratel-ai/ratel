"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { skipOnboardingStepAction } from "@/app/onboarding/actions";
import type { OnboardingStepId, StepState } from "@/lib/console/onboarding/flow/steps";

/**
 * Under a step: skip it (or undo the skip), leave it for later, go on, or leave for the dashboard.
 * A skip goes through `skipOnboardingStepAction`, as `onboarding_skip_step` does over MCP.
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
  const forwardLabel = nextHref ? "Continue" : "Finish";
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-4">
      <div className="flex flex-wrap items-center gap-2">
        {/* On a phone the step's own buttons come first, the way out under them. */}
        <Link
          href={dashboardHref}
          className={cn(buttonVariants({ variant: "ghost" }), "-ml-3 max-sm:order-last")}
        >
          Go to dashboard
        </Link>
        <span className="flex-1 max-sm:hidden" />
        {state === "todo" && skippable ? (
          <Button variant="ghost" disabled={pending} onClick={() => setSkipped(true)}>
            {pending ? "Skipping…" : "Skip this step"}
          </Button>
        ) : null}
        {state === "skipped" ? (
          <Button variant="ghost" disabled={pending} onClick={() => setSkipped(false)}>
            {pending ? "Undoing…" : "Undo skip"}
          </Button>
        ) : null}
        {state === "todo" ? (
          <Link href={forward} className={buttonVariants({ variant: "secondary" })}>
            {nextHref ? "Do it later" : "Finish later"}
          </Link>
        ) : (
          <Link href={forward} className={buttonVariants({ variant: "primary" })}>
            {forwardLabel}
          </Link>
        )}
      </div>
      {error ? (
        <p role="alert" className="text-ui text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
