"use client";

import { Button } from "@ratel/design-system/button";
import { DotLoader } from "@ratel/design-system/dot-matrix";
import { Callout } from "@ratel/design-system/states";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { sendTestTraceAction } from "@/app/(console)/project/[projectId]/setup-actions";
import { useFirstDataPoll } from "@/components/console/onboarding/use-first-data-poll";
import type { TestTraceResult } from "@/lib/console/onboarding/test-trace";

/**
 * Step 3 of the setup guide: a live wait that replaces the guide with the Overview as soon as the
 * first data is in (no reload), and "Send a test trace" to prove the key, BASE_URL and the proxy
 * with one click. The poll stops while the tab is hidden.
 */
export function FirstDataWait({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [result, setResult] = useState<TestTraceResult | null>(null);
  const [sending, startSending] = useTransition();

  useFirstDataPoll(projectId);

  const send = () =>
    startSending(async () => {
      setResult(null);
      const answer = await sendTestTraceAction(projectId).catch(
        (): TestTraceResult => ({ ok: false, message: "The request did not finish. Try again." }),
      );
      // Still sending until the refreshed page (with the trace) is on screen.
      startSending(() => {
        setResult(answer);
        if (answer.ok) router.refresh();
      });
    });

  return (
    <div className="flex w-full flex-col items-start gap-3">
      <div className="flex items-center gap-3 text-ui text-fg-muted">
        <DotLoader label="Waiting for your first event" size="sm" />
        {/* The loader already announces this; the words are for sighted readers. */}
        <span aria-hidden>Waiting for your first event…</span>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="secondary" loading={sending} onClick={send}>
          Send a test trace
        </Button>
        <span className="text-xs text-fg-subtle">
          One model call span to this install, with a key that is revoked right after.
        </span>
      </div>
      {result ? (
        <div aria-live="polite" className="w-full">
          <Callout
            tone={result.ok ? "success" : "danger"}
            title={result.ok ? "Test trace sent" : "Test trace failed"}
          >
            {result.message}
          </Callout>
        </div>
      ) : null}
    </div>
  );
}
