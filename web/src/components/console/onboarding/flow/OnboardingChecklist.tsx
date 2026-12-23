import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { STEP_GUIDANCE } from "@/lib/console/onboarding/flow/guidance";
import type { OnboardingFlow, OnboardingStepId } from "@/lib/console/onboarding/flow/steps";
import {
  checklistItems,
  checklistVisible,
  dismissedSteps,
  flowStepHref,
  type WalkState,
  withoutStep,
} from "@/lib/console/onboarding/flow/walk";
import { ChecklistDismiss } from "./ChecklistDismiss";

/** The checklist shows this many of the steps left; the rest are a count. */
export const CHECKLIST_SHOWN = 3;

/** What a step says over its name, when its state is worth a word: one to do says nothing. */
const STATE_LABEL: Partial<Record<WalkState, string>> = {
  running: "Running",
  skipped: "Skipped",
};

/**
 * The Overview's next steps, across the page: the next three things worth adding once runs are
 * in (a scorer, Slack, GitHub...), each a link to its step. They are offers, not unfinished
 * setup: the first run ended on its closing screen, so nothing here counts steps or asks the
 * person to "finish". Nothing once all are done or dismissed, while only background work is
 * left, or while the first trace is still to come.
 */
export function OnboardingChecklist({
  projectId,
  flow: whole,
  canDismiss,
  askedElsewhere = null,
}: {
  projectId: string;
  flow: OnboardingFlow;
  /** False inside a support session: the operator looks, and skips nothing. */
  canDismiss: boolean;
  /** A step that another part of the page asks this member for: not listed here as well. */
  askedElsewhere?: OnboardingStepId | null;
}) {
  const flow = askedElsewhere ? withoutStep(whole, askedElsewhere) : whole;
  if (!checklistVisible(flow) || !flow.next) return null;
  const items = checklistItems(flow);
  const more = items.length - CHECKLIST_SHOWN;
  return (
    <section
      aria-labelledby="onboarding-checklist"
      className="w-full overflow-hidden rounded-xl bg-raised ring-1 ring-line/60"
    >
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4">
        <h2 id="onboarding-checklist" className="min-w-0 flex-1 text-sm font-medium text-fg">
          Next steps
        </h2>
        {canDismiss ? (
          <ChecklistDismiss projectId={projectId} steps={dismissedSteps(whole)} />
        ) : null}
      </div>
      <ol
        aria-label="Next steps"
        className="grid border-t border-line/60 sm:auto-cols-fr sm:grid-flow-col sm:divide-x sm:divide-line/60 max-sm:divide-y max-sm:divide-line/60"
      >
        {items.slice(0, CHECKLIST_SHOWN).map((item) => {
          const label = STATE_LABEL[item.state];
          return (
            <li key={item.id} className="min-w-0">
              <Link
                href={flowStepHref(projectId, item.id)}
                className="group flex h-full items-center gap-3 px-5 py-3.5 outline-none transition-colors duration-120 hover:bg-hover/50 focus-visible:bg-hover/50"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  {label ? <span className="text-xs text-fg-subtle">{label}</span> : null}
                  <span className="truncate text-ui font-medium text-fg">
                    {STEP_GUIDANCE[item.id].title}
                  </span>
                </span>
                <ArrowRight
                  aria-hidden
                  className="size-4 shrink-0 text-fg-faint transition-[color,translate] duration-150 group-hover:translate-x-0.5 group-hover:text-fg-muted motion-reduce:transition-none"
                />
              </Link>
            </li>
          );
        })}
      </ol>
      {more > 0 ? (
        <p className="border-t border-line/60 px-5 py-2.5 text-xs text-fg-subtle tabular-nums">
          {more === 1 ? "1 more" : `${more} more`}
        </p>
      ) : null}
    </section>
  );
}
