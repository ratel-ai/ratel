import { type StepState as MarkState, Steps } from "@ratel/design-system/steps";
import Link from "next/link";
import { STEP_GUIDANCE } from "@/lib/console/onboarding/flow/guidance";
import { flowStepHref, type WalkItem, type WalkState } from "@/lib/console/onboarding/flow/walk";

/** How the design system's checklist marks each state of a step. */
export const WALK_MARK: Readonly<Record<WalkState, MarkState>> = {
  done: "done",
  running: "running",
  skipped: "skipped",
  next: "current",
  todo: "todo",
};

/**
 * The flow's steps in order, each a link to its page: the stepper beside a step, and the Overview
 * checklist. Hidden steps are not in `items`. Without a project (the naming page) the steps are
 * not links.
 */
export function OnboardingStepper({
  projectId,
  items,
  label,
  className,
}: {
  projectId?: string;
  items: readonly WalkItem[];
  label: string;
  className?: string;
}) {
  return (
    <Steps
      label={label}
      density="compact"
      className={className}
      steps={items.map((item) => ({
        id: item.id,
        state: WALK_MARK[item.state],
        selected: item.selected,
        title: projectId ? (
          <Link
            href={flowStepHref(projectId, item.id)}
            className="after:absolute after:inset-0 hover:underline focus-visible:outline-none"
          >
            {STEP_GUIDANCE[item.id].title}
          </Link>
        ) : (
          STEP_GUIDANCE[item.id].title
        ),
      }))}
    />
  );
}
