import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Skeleton } from "@ratel/design-system/states";
import { X } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { SmoothHeight, StepContent } from "./StepMotion";

/**
 * From a tablet up the step sits on a dark card, centred on the page, that stands out against the
 * backdrop with no border. On a phone there is no card: the step spans the page.
 */
const CARD =
  "relative sm:rounded-2xl sm:bg-rail sm:p-10 sm:shadow-[0_40px_120px_-48px_color-mix(in_srgb,var(--ds-shadow-ink,black)_100%,transparent)] sm:ring-1 sm:ring-line/40";

/** The step's title is the page's one heading; the close button keeps clear of it. */
const BODY = "flex min-w-0 flex-col gap-8 [&>section>header>h1]:pr-10";

/**
 * One step of the onboarding flow, alone on the page: its title, what it is for, its content and
 * the way on (Back and the step's actions, in `actions`). A hairline along the top of the card
 * fills as the steps go by.
 */
export function OnboardingFlowView({
  step,
  closeHref,
  place,
  panel,
  actions,
}: {
  /** The step shown: a new one fades in (`StepMotion`). */
  step: string;
  /** Leaves the flow (the project's dashboard); none on a first project. */
  closeHref?: string;
  /** Where the step sits among the shown ones, from one. */
  place: { index: number; total: number };
  panel: ReactNode;
  actions?: ReactNode;
}) {
  const filled = Math.min(1, Math.max(0, place.index / Math.max(1, place.total)));
  return (
    <div data-onboarding-flow className="card-enter mx-auto flex w-full max-w-xl flex-col">
      <div className={CARD}>
        <div
          role="progressbar"
          aria-label="Setup progress"
          aria-valuemin={1}
          aria-valuemax={place.total}
          aria-valuenow={place.index}
          aria-valuetext={`Step ${place.index} of ${place.total}`}
          className="absolute inset-x-0 top-0 h-0.5 overflow-hidden bg-line/40 sm:rounded-t-2xl"
        >
          <div
            className="onboarding-progress h-full bg-accent"
            style={{ width: `${filled * 100}%` }}
          />
        </div>
        {closeHref ? (
          <Link
            href={closeHref}
            aria-label="Close setup"
            title="Close setup"
            className={cn(
              buttonVariants({ variant: "ghost", size: "sm" }),
              "absolute -top-1 -right-2 size-8 p-0 text-fg-subtle sm:top-4 sm:right-4",
            )}
          >
            <X aria-hidden className="size-4" />
          </Link>
        ) : null}
        <SmoothHeight>
          <StepContent step={step} index={place.index}>
            <div className={BODY}>
              {panel}
              {actions}
            </div>
          </StepContent>
        </SmoothHeight>
      </div>
    </div>
  );
}

/** The page before its reads: the same card, its title and content in outline. */
export function OnboardingFlowSkeleton() {
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col">
      <div role="status" aria-busy="true" className={CARD}>
        <span className="sr-only">Loading the setup step…</span>
        <div className="flex flex-col gap-4">
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="mt-2 h-40 w-full" />
        </div>
      </div>
    </div>
  );
}
