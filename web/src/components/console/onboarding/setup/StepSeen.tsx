"use client";

import { useEffect } from "react";
import { trackOnboardingStepAction } from "@/app/onboarding/actions";
import { stepSeenKey } from "@/lib/console/onboarding/flow/step-events";

/**
 * Says once per tab that a setup card was shown in a state (`onboarding_step_viewed`): the flow's
 * funnel. The page is read again every few seconds while something runs, so the tab keeps what it
 * already said. It draws nothing, and a failed send is dropped: it is a measure, not a feature.
 */
export function StepSeen({
  projectId,
  step,
  state,
  place = null,
  total = null,
}: {
  projectId: string;
  step: string;
  state: string;
  /** Where the card is in the count of the plan; null for one that is not in it. */
  place?: number | null;
  total?: number | null;
}) {
  useEffect(() => {
    const key = stepSeenKey(projectId, step, state);
    try {
      if (window.sessionStorage.getItem(key)) return;
      window.sessionStorage.setItem(key, "1");
    } catch {
      // A tab that keeps nothing would send on every read of the page: it sends nothing.
      return;
    }
    void trackOnboardingStepAction(projectId, { step, place, total }, state).catch(() => undefined);
  }, [projectId, step, state, place, total]);
  return null;
}
