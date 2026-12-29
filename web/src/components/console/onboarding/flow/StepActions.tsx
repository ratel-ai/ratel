"use client";

import { buttonVariants } from "@ratel/design-system/button-variants";
import { LinkPending } from "@ratel/design-system/link-pending";
import { Pending } from "@ratel/design-system/pending";
import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState, useTransition } from "react";
import { skipOnboardingStepsAction } from "@/app/onboarding/actions";
import type { OnboardingStepId, StepState } from "@/lib/console/onboarding/flow/steps";
import { STEP_CTA_SLOT } from "./step-cta";

/**
 * Under a step, one row: Back on the left, to the step before; on the right Skip for now (it moves
 * to the next step), then the step's own action (`StepCta`), or Continue once the step is done or
 * running. A skipped step shows as one to do: skipping is for now. A skip goes through `skipOnboardingStepsAction`, as `onboarding_skip_step`
 * does over MCP.
 */
export function StepActions({
  projectId,
  step,
  state,
  skippable,
  prevHref = null,
  nextHref,
  dashboardHref,
}: {
  projectId: string;
  step: OnboardingStepId;
  state: StepState;
  skippable: boolean;
  /** The step before this one, or null on the first. */
  prevHref?: string | null;
  /** The step after this one, or null on the last. */
  nextHref: string | null;
  dashboardHref: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function skip() {
    setError(null);
    startTransition(async () => {
      const result = await skipOnboardingStepsAction(projectId, [step], true);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      router.push(nextHref ?? dashboardHref);
    });
  }

  const forward = nextHref ?? dashboardHref;
  const open = state === "todo" || state === "skipped";
  return (
    <div className="flex flex-col gap-4">
      {/* While the next step loads, the step dims (`StepContent`); it stays usable. */}
      <Pending when={pending} reach="region" />
      <div className="flex items-center gap-5">
        {prevHref ? (
          <Link
            href={prevHref}
            className="-ml-1 inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-ui text-fg-subtle transition-colors duration-120 hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
          >
            <ChevronLeft aria-hidden className="size-4" />
            Back
            <LinkPending reach="region" />
          </Link>
        ) : null}
        <span aria-hidden className="flex-1" />
        {open && skippable ? (
          // Hidden once the step says it worked and moves on by itself (`data-step-settled`,
          // step-transitions.css): there is nothing left to skip.
          <span data-step-skip className="contents">
            <QuietButton pending={pending} onClick={skip}>
              {pending ? "Skipping…" : "Skip for now"}
            </QuietButton>
          </span>
        ) : null}
        <span id={STEP_CTA_SLOT} className="contents" />
        {open ? null : (
          <Link href={forward} className={buttonVariants({ variant: "primary" })}>
            {nextHref ? "Continue" : "Finish"}
            <LinkPending reach="region" />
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
