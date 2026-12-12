"use client";

import { Button } from "@ratel/design-system/button";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { skipOnboardingStepAction } from "@/app/onboarding/actions";
import type { OnboardingStepId } from "@/lib/console/onboarding/flow/steps";

/**
 * Hides the Overview checklist for good: a skip of each step left, through the same action as a
 * step's own skip (`onboarding_skip_step` over MCP). Each skip is undone on its step's page.
 */
export function ChecklistDismiss({
  projectId,
  steps,
}: {
  projectId: string;
  steps: readonly OnboardingStepId[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function dismiss() {
    setError(null);
    startTransition(async () => {
      for (const step of steps) {
        const result = await skipOnboardingStepAction(projectId, step, true);
        if (!result.ok) {
          setError(result.error);
          router.refresh();
          return;
        }
      }
      router.refresh();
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
