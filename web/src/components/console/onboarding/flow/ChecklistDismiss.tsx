"use client";

import { Button } from "@ratel/design-system/button";
import { useState, useTransition } from "react";
import { skipOnboardingStepAction } from "@/app/onboarding/actions";
import type { OnboardingStepId } from "@/lib/console/onboarding/flow/steps";

/**
 * Hides the Overview checklist for good: a skip of each step left, in one call of the same action
 * as a step's own skip (`onboarding_skip_step` over MCP). Each skip is undone on its step's page.
 * The action invalidates the Overview, so the answer already carries the page without the
 * checklist: no refresh after it.
 */
export function ChecklistDismiss({
  projectId,
  steps,
}: {
  projectId: string;
  steps: readonly OnboardingStepId[];
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function dismiss() {
    setError(null);
    startTransition(async () => {
      const result = await skipOnboardingStepAction(projectId, steps, true);
      if (!result.ok) setError(result.error);
    });
  }

  return (
    <>
      <Button variant="ghost" size="sm" disabled={pending} onClick={dismiss}>
        {pending ? "Dismissing…" : "Dismiss"}
      </Button>
      {error ? (
        <p role="alert" className="basis-full text-ui text-danger">
          {error}
        </p>
      ) : null}
    </>
  );
}
