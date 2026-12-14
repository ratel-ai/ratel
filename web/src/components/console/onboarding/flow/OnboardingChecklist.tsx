import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { STEP_GUIDANCE } from "@/lib/console/onboarding/flow/guidance";
import type { OnboardingFlow } from "@/lib/console/onboarding/flow/steps";
import {
  checklistDone,
  checklistItems,
  checklistVisible,
  dismissedSteps,
  flowStepHref,
  type WalkState,
} from "@/lib/console/onboarding/flow/walk";
import { ChecklistDismiss } from "./ChecklistDismiss";

/** The checklist shows this many of the steps left; the rest are a count. */
export const CHECKLIST_SHOWN = 3;

/** What a step left says under its name. */
const STATE_LABEL: Partial<Record<WalkState, string>> = {
  next: "Next",
  running: "Running",
  todo: "To do",
  skipped: "Skipped",
};

/**
 * The Overview's reminder of the setup steps left, across the page: how far along it is, the way
 * back into `/onboarding` at the next step, and the next three steps, each a link to its page.
 * Nothing once the flow is complete, dismissed, or waiting only on background work.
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
  const total = flow.steps.length;
  const done = checklistDone(flow);
  const more = items.length - CHECKLIST_SHOWN;
  return (
    <section
      aria-labelledby="onboarding-checklist"
      className="w-full overflow-hidden rounded-xl bg-raised ring-1 ring-line/60"
    >
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-2">
          <h2 id="onboarding-checklist" className="text-sm font-medium text-fg">
            Finish setting up
          </h2>
          <div className="flex items-center gap-3">
            <div aria-hidden className="h-1 w-32 shrink-0 overflow-hidden rounded-full bg-line/60">
              <div
                className="h-full rounded-full bg-accent"
                style={{ width: `${(done / Math.max(1, total)) * 100}%` }}
              />
            </div>
            <p className="text-xs text-fg-muted tabular-nums">
              {done} of {total} steps done
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {canDismiss ? (
            <ChecklistDismiss projectId={projectId} steps={dismissedSteps(flow)} />
          ) : null}
          <Link
            href={flowStepHref(projectId, flow.next)}
            className={buttonVariants({ variant: "primary", size: "sm" })}
          >
            Continue setup
          </Link>
        </div>
      </div>
      <ol
        aria-label="Setup steps left"
        className="grid border-t border-line/60 sm:auto-cols-fr sm:grid-flow-col sm:divide-x sm:divide-line/60 max-sm:divide-y max-sm:divide-line/60"
      >
        {items.slice(0, CHECKLIST_SHOWN).map((item) => {
          const next = item.state === "next";
          return (
            <li key={item.id} className="min-w-0">
              <Link
                href={flowStepHref(projectId, item.id)}
                className="group flex h-full items-center gap-3 px-5 py-3.5 outline-none transition-colors duration-120 hover:bg-hover/50 focus-visible:bg-hover/50"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span
                    className={cn(
                      "flex items-center gap-1.5 text-xs",
                      next ? "text-accent" : "text-fg-subtle",
                    )}
                  >
                    {next ? <span aria-hidden className="size-1.5 rounded-full bg-accent" /> : null}
                    {STATE_LABEL[item.state] ?? ""}
                  </span>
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
          {more === 1 ? "1 more step after these" : `${more} more steps after these`}
        </p>
      ) : null}
    </section>
  );
}
