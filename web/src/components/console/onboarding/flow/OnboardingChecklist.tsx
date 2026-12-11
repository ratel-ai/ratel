import { buttonVariants } from "@ratel/design-system/button-variants";
import Link from "next/link";
import type { OnboardingFlow } from "@/lib/console/onboarding/flow/steps";
import {
  checklistItems,
  checklistVisible,
  dismissedSteps,
  flowStepHref,
} from "@/lib/console/onboarding/flow/walk";
import { ChecklistDismiss } from "./ChecklistDismiss";
import { OnboardingStepper } from "./OnboardingStepper";

/** The checklist shows this many of the steps left; the rest are a count. */
export const CHECKLIST_SHOWN = 3;

/**
 * The Overview's reminder of the setup steps left, each a link into `/onboarding`. Nothing once
 * the flow is complete, dismissed, or waiting only on background work.
 */
export function OnboardingChecklist({
  projectId,
  flow,
  canDismiss,
}: {
  projectId: string;
  flow: OnboardingFlow;
  /** False inside a support session: the operator looks, and skips nothing. */
  canDismiss: boolean;
}) {
  if (!checklistVisible(flow) || !flow.next) return null;
  const items = checklistItems(flow);
  const done = flow.steps.length - items.length;
  const more = items.length - CHECKLIST_SHOWN;
  return (
    <section
      aria-labelledby="onboarding-checklist"
      className="flex max-w-xl flex-col gap-3 rounded-lg border border-line bg-raised p-4"
    >
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1 basis-56">
          <h2 id="onboarding-checklist" className="text-sm font-semibold text-fg">
            Finish setting up
          </h2>
          <p className="mt-0.5 text-ui text-fg-muted tabular-nums">
            {done} of {flow.steps.length} steps done
          </p>
        </div>
        <Link
          href={flowStepHref(projectId, flow.next)}
          className={buttonVariants({ variant: "primary", size: "sm" })}
        >
          Continue setup
        </Link>
        {canDismiss ? (
          <ChecklistDismiss projectId={projectId} steps={dismissedSteps(flow)} />
        ) : null}
      </div>
      <OnboardingStepper
        projectId={projectId}
        items={items.slice(0, CHECKLIST_SHOWN)}
        label="Setup steps left"
      />
      {more > 0 ? (
        <p className="pl-2 text-ui text-fg-subtle tabular-nums">
          {more === 1 ? "1 more step after these" : `${more} more steps after these`}
        </p>
      ) : null}
    </section>
  );
}
