import { BadgerMark } from "@ratel/design-system/badger-mark";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { X } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { AgentGuide } from "./AgentGuide";
import { FlowFrame, FlowPending, StepContent } from "./StepMotion";

/**
 * The page around the card: the same on the naming step (`/onboarding`) and on the steps after
 * it (`/onboarding/<projectId>`), so the card does not move when the route changes. The badger
 * sits above the card, so the page keeps room for it at the top.
 */
export const FLOW_MAIN =
  "relative flex min-h-dvh items-start justify-center px-4 py-10 sm:px-6 sm:pt-[12vh] sm:pb-16";

/** The card: centred on the page, it stands out against the backdrop with no border. */
const CARD =
  "relative rounded-2xl bg-rail p-5 shadow-[0_40px_120px_-48px_color-mix(in_srgb,var(--ds-shadow-ink,black)_100%,transparent)] ring-1 ring-line/40 sm:p-10";

/** The step's title is the page's one heading; the close button keeps clear of it. */
const BODY = "flex min-w-0 flex-col gap-8 [&>section>header>h1]:pr-10";

/** The close button's place and look; the skeleton draws the same mark where it will be. */
const CLOSE = cn(
  buttonVariants({ variant: "ghost", size: "sm" }),
  "absolute top-2 right-2 size-8 p-0 text-fg-subtle sm:top-4 sm:right-4",
);

/**
 * The onboarding card that stays while the steps change in it (`StepMotion`): the Ratel badger
 * standing on its top edge, a hairline along its top that fills as the steps go by, the close
 * button to the dashboard (none on a first project), and the step (`OnboardingFlowView`). None of
 * them moves or fades when the step changes. `/onboarding/<projectId>` draws it in its layout.
 */
export function OnboardingFlowFrame({
  flow,
  closeHref,
  children,
}: {
  /** The project's id, "new" on the naming step, or null before the route knows (`FlowFrame`). */
  flow: string | null;
  /** Leaves the flow; none on a first project. "pending" draws the mark without the link yet. */
  closeHref?: string | "pending";
  children: ReactNode;
}) {
  return (
    <FlowFrame
      flow={flow}
      // Room above the card for the badger: its height at each width (552 × 256 mark).
      className="mx-auto flex w-full max-w-xl flex-col pt-[49px] sm:pt-[73px]"
      card={CARD}
      chrome={
        <>
          <FlowBadger />
          {closeHref === "pending" ? (
            <span aria-hidden className={CLOSE}>
              <X className="size-4" />
            </span>
          ) : closeHref ? (
            <Link href={closeHref} aria-label="Close setup" title="Close setup" className={CLOSE}>
              <X aria-hidden className="size-4" />
            </Link>
          ) : null}
        </>
      }
    >
      {children}
    </FlowFrame>
  );
}

/**
 * One step of the onboarding flow: what the project agent says over it, its title, what it is
 * for, its content and the way on (Back and the step's actions, in `actions`). It goes in
 * `OnboardingFlowFrame`, which moves from one step to the next (`StepMotion`).
 */
export function OnboardingFlowView({
  step,
  place,
  panel,
  actions,
  guide,
}: {
  /** The step shown: a new one cross-fades with the one before (`StepMotion`). */
  step: string;
  /** Where the step sits among the shown ones, from one. */
  place: { index: number; total: number };
  panel: ReactNode;
  actions?: ReactNode;
  /** What the project agent says over the step; on the first step, its introduction. */
  guide?: { intro: boolean; text: string };
}) {
  return (
    <StepContent step={step} index={place.index} total={place.total}>
      {guide ? (
        <div className="mb-6 pr-10">
          <AgentGuide intro={guide.intro} text={guide.text} />
        </div>
      ) : null}
      <div className={BODY}>
        {panel}
        {actions}
      </div>
    </StepContent>
  );
}

/**
 * The card before the route's reads: the same frame. While the next step loads, the step that
 * left stays in it (the naming step, while the project loads); on a first load, the outline of a
 * step.
 */
export function OnboardingFlowSkeleton() {
  return (
    <OnboardingFlowFrame flow={null} closeHref="pending">
      <div role="status" aria-busy="true">
        <span className="sr-only">Loading the setup step…</span>
        <FlowPending />
      </div>
    </OnboardingFlowFrame>
  );
}

/** What the inner Suspense of the card shows while a step loads: the frame is already there. */
export function OnboardingStepPending() {
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">Loading the setup step…</span>
      <FlowPending />
    </div>
  );
}

/**
 * The Ratel badger (`@ratel/brand/assets/logo-vector.svg`, facing right) standing on the card:
 * outside it, its feet on the card's top edge, its left edge on the heading's. Evergreen on the
 * light theme, cream on the dark one (`brand-cream`). Part of the frame: it never moves with a
 * step. The frame keeps its height free above the card, so it never clips.
 */
function FlowBadger() {
  return (
    <div aria-hidden className="pointer-events-none absolute bottom-full left-5 sm:left-10">
      <BadgerMark className="block h-auto w-[104px] text-brand-cream sm:w-[156px]" />
    </div>
  );
}
