"use client";

import { Button } from "@ratel/design-system/button";
import { DotLoader } from "@ratel/design-system/dot-matrix";
import { LinkPending } from "@ratel/design-system/link-pending";
import { Callout } from "@ratel/design-system/states";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { sendTestTraceAction } from "@/app/(console)/project/[projectId]/setup-actions";
import { useFirstDataPoll } from "@/components/console/onboarding/use-first-data-poll";
import type { TestTraceResult } from "@/lib/console/onboarding/test-trace";
import { StepCta } from "../step-cta";

/**
 * Under the traces step's setup: it waits for the first trace and, once it is in, the step reads
 * done and shows it, with no reload, and only then offers Continue. Before that the one way on is
 * a quiet "I'll connect later", which goes on to the next step of the walk (the flow's pill
 * keeps watching for the trace): the runs are what Ratel works on, so the step does not read as
 * one to click through. "Send a test trace" proves the
 * address and the key with one click (the Overview's setup guide has the same button).
 */
export function TracesWait({ projectId, nextHref }: { projectId: string; nextHref: string }) {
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
      // Still sending until the refreshed step (with the trace) is on screen.
      startSending(() => {
        setResult(answer);
        if (answer.ok) router.refresh();
      });
    });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="flex items-center gap-2.5 text-ui text-fg-muted">
          <DotLoader label="Waiting for the first trace" size="sm" />
          {/* The loader already announces this; the words are for sighted readers. */}
          <span aria-hidden>Waiting for the first trace…</span>
        </p>
        <span aria-hidden className="flex-1" />
        <Button size="sm" variant="secondary" loading={sending} onClick={send}>
          Send a test trace
        </Button>
      </div>
      {result && !result.ok ? (
        <div aria-live="polite">
          <Callout tone="danger" title="Test trace failed">
            {result.message}
          </Callout>
        </div>
      ) : null}
      <StepCta>
        {/* Quiet on purpose: sending the runs is this step's one action, and it is above. */}
        <Link
          href={nextHref}
          className="text-ui text-fg-subtle underline-offset-4 transition-colors duration-120 hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
        >
          I’ll connect later
          <LinkPending reach="region" />
        </Link>
      </StepCta>
    </div>
  );
}
