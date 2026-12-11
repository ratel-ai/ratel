import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Skeleton } from "@ratel/design-system/states";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { MovingPart, StepContent } from "./StepMotion";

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
 * the way on. Above the card, the project's name in one quiet line; under it, where the step sits
 * in the flow ("‹ 2 / 9 ›"), with the steps before and after. The naming page has no project yet:
 * its eyebrow is the organization and its arrows lead nowhere.
 */
export function OnboardingFlowView({
  step,
  eyebrow,
  closeHref,
  place,
  prevHref,
  nextHref,
  panel,
  actions,
}: {
  /** The step shown: a new one crossfades in (`StepMotion`). */
  step: string;
  /** The project's name (the organization's before it exists). */
  eyebrow: string;
  /** Leaves the flow (the project's dashboard); none on a first project. */
  closeHref?: string;
  /** Where the step sits among the shown ones, from one. */
  place: { index: number; total: number };
  prevHref?: string | null;
  nextHref?: string | null;
  panel: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div data-onboarding-flow className="card-enter mx-auto flex w-full max-w-xl flex-col">
      <MovingPart name="onboarding-eyebrow">
        <p className="mb-5 truncate text-xs text-fg-faint sm:mb-3 sm:px-1">{eyebrow}</p>
      </MovingPart>
      <MovingPart name="onboarding-card">
        <div className={CARD}>
          {closeHref ? (
            <MovingPart name="onboarding-close">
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
            </MovingPart>
          ) : null}
          <StepContent step={step} index={place.index}>
            <div className={BODY}>
              {panel}
              {actions}
            </div>
          </StepContent>
        </div>
      </MovingPart>
      <MovingPart name="onboarding-steps">
        <nav
          aria-label="Setup steps"
          className="mt-6 flex items-center justify-center gap-2 text-fg-faint"
        >
          <StepArrow href={prevHref ?? null} label="Previous step" direction="prev" />
          <span className="text-xs whitespace-nowrap tabular-nums">
            {place.index} / {place.total}
          </span>
          <StepArrow href={nextHref ?? null} label="Next step" direction="next" />
        </nav>
      </MovingPart>
    </div>
  );
}

function StepArrow({
  href,
  label,
  direction,
}: {
  href: string | null;
  label: string;
  direction: "prev" | "next";
}) {
  const Icon = direction === "prev" ? ChevronLeft : ChevronRight;
  if (!href) return <Icon aria-hidden className="size-4 opacity-30" />;
  return (
    <Link
      href={href}
      aria-label={label}
      title={label}
      className="rounded-md p-1 transition-colors duration-120 hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
    >
      <Icon aria-hidden className="size-4" />
    </Link>
  );
}

/** The page before its reads: the same card, its title and content in outline. */
export function OnboardingFlowSkeleton() {
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col">
      <Skeleton className="mb-5 h-3 w-40 sm:mb-3" />
      <div role="status" aria-busy="true" className={CARD}>
        <span className="sr-only">Loading the setup step…</span>
        <div className="flex flex-col gap-4">
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="mt-2 h-40 w-full" />
        </div>
      </div>
      <div className="mt-6 flex justify-center">
        <Skeleton className="h-4 w-16" />
      </div>
    </div>
  );
}
