import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { X } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { AgentGuide } from "./AgentGuide";
import { FlowCard, FlowPending, FlowProgress, SmoothHeight, StepContent } from "./StepMotion";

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
 * fills as the steps go by. From one step to the next the card stays in place (`StepMotion`).
 */
export function OnboardingFlowView({
  flow,
  step,
  closeHref,
  place,
  panel,
  actions,
  guide,
}: {
  /** The flow: the project's id, or "new" on the naming step (`FlowCard`). */
  flow: string;
  /** The step shown: a new one fades in (`StepMotion`). */
  step: string;
  /** Leaves the flow (the project's dashboard); none on a first project. */
  closeHref?: string;
  /** Where the step sits among the shown ones, from one. */
  place: { index: number; total: number };
  panel: ReactNode;
  actions?: ReactNode;
  /** What the project agent says over the step; on the first step, its introduction. */
  guide?: { intro: boolean; text: string };
}) {
  return (
    <FlowCard flow={flow} className="mx-auto flex w-full max-w-xl flex-col">
      <div className={CARD}>
        <FlowProgress index={place.index} total={place.total} />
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
          {/* Inside the measured box, so a change of the guide's size is a transition too. */}
          {guide ? (
            <div className="mb-6 pr-10">
              <AgentGuide step={step} intro={guide.intro} text={guide.text} />
            </div>
          ) : null}
          <StepContent step={step} index={place.index}>
            <div className={BODY}>
              {panel}
              {actions}
            </div>
          </StepContent>
        </SmoothHeight>
      </div>
    </FlowCard>
  );
}

/**
 * The page before its reads: the same card. While the next step loads, it keeps the last step's
 * height and progress, so the frame does not move; on the first load, the outline of a step.
 */
export function OnboardingFlowSkeleton() {
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col">
      <div role="status" aria-busy="true" className={CARD}>
        <span className="sr-only">Loading the setup step…</span>
        <FlowPending />
      </div>
    </div>
  );
}
