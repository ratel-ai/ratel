"use client";

import { DotLoader } from "@ratel/design-system/dot-matrix";
import { sandboxStepFactAction } from "@/app/onboarding/actions";
import { usePollRefresh } from "@/components/console/onboarding/use-first-data-poll";
import type { StepFact } from "@/lib/console/onboarding/flow/steps";

/**
 * Under the sandbox step's setup: it waits for the first push and, once a version builds or is
 * ready, the step reads it with no reload. The step's own actions still go on without it.
 */
export function SandboxWait({ projectId, now }: { projectId: string; now: StepFact }) {
  usePollRefresh(async () => {
    const { fact } = await sandboxStepFactAction(projectId);
    return fact !== null && fact !== now;
  });
  const label = now === "running" ? "Building the sandbox" : "Waiting for the first push";
  return (
    <p className="flex items-center gap-2.5 text-ui text-fg-muted">
      <DotLoader label={label} size="sm" />
      <span aria-hidden>{label}…</span>
    </p>
  );
}
