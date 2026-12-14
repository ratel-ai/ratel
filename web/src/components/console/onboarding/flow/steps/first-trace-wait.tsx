"use client";

import { DotLoader } from "@ratel/design-system/dot-matrix";
import { useFirstDataPoll } from "@/components/console/onboarding/use-first-data-poll";

/**
 * Under the traces step's setup: it waits for the first trace and, once it is in, the step reads
 * done and shows it, with no reload. The step's own actions still go on without it.
 */
export function FirstTraceWait({ projectId }: { projectId: string }) {
  useFirstDataPoll(projectId);
  return (
    <p className="flex items-center gap-2.5 text-ui text-fg-muted">
      <DotLoader label="Waiting for the first trace" size="sm" />
      {/* The loader already announces this; the words are for sighted readers. */}
      <span aria-hidden>Waiting for the first trace…</span>
    </p>
  );
}
