"use client";

import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { DotLoader } from "@ratel/design-system/dot-matrix";
import { toast } from "@ratel/design-system/toast";
import { Check } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { actOnAgentCardAction } from "@/app/(console)/project/[projectId]/agent/card-actions";
import { CopyChangeButton } from "@/components/console/fixes/CopyChangeButton";
import { RunTimeline } from "@/components/console/traces/RunTimeline";
import {
  beatAfter,
  SAMPLE_BEAT_LABEL,
  SAMPLE_BEATS,
  type SampleBeat,
  type SampleFinding,
  type SampleFix,
  type SampleGuard,
} from "@/lib/console/onboarding/flow/sample-loop";
import type { RunTimeline as RunTimelineModel } from "@/lib/views/traces/run-timeline";
import { StepCta } from "../step-cta";
import { SuccessThenNext } from "./success-then-next";

/** How often a beat that waits on the sample (its seed, its first reading) reads the page again. */
const WAIT_REFRESH_MS = 3_000;

/** Reads the page again every few seconds while `waiting`, and not while the tab is hidden. */
function useRefreshWhile(waiting: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, WAIT_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [waiting, router]);
}

/** The sample project is still being seeded: the step waits for it, and can be skipped. */
export function SamplePreparing() {
  useRefreshWhile(true);
  return (
    <p role="status" className="flex items-center gap-2.5 text-ui text-fg-muted">
      <DotLoader label="Preparing the sample agent" size="sm" />
      <span aria-hidden>Preparing the sample agent…</span>
    </p>
  );
}

/**
 * The sample step's three beats, one at a time in the step's own surface: the finding (a tool of
 * the sample that fails, with one of the runs behind it), the fix (the one its Fixes page lists,
 * with the prompt to copy) and the guard (the project agent's proposal: Accept makes the alert
 * in the sample project, with the card's own action). The beat's action is the step's action
 * (`StepCta`); the beats above it go back. Accepting ends the step: it says so, then the flow
 * moves on.
 */
export function SampleLoop({
  sampleProjectId,
  finding,
  timeline,
  traceHref,
  fix,
  fixHref,
  guard,
  nextHref,
}: {
  sampleProjectId: string;
  finding: SampleFinding;
  /** One run with a failed call of the tool, as the trace page draws it. */
  timeline: RunTimelineModel | null;
  traceHref: string | null;
  /** Null while the sample's first reading is still being made. */
  fix: SampleFix | null;
  fixHref: string | null;
  /** Null when the card cannot be read: the beat then only leads on. */
  guard: SampleGuard | null;
  nextHref: string;
}) {
  const router = useRouter();
  const [beat, setBeat] = useState<SampleBeat>("finding");
  const [accepting, setAccepting] = useState(false);
  const [accepted, setAccepted] = useState(false);
  useRefreshWhile(beat === "fix" && fix === null);
  const after = beatAfter(beat);

  async function accept() {
    if (!guard) return;
    setAccepting(true);
    const result = await actOnAgentCardAction({
      projectId: sampleProjectId,
      cardId: guard.cardId,
      action: "accept",
    }).catch(() => ({ ok: false as const, error: "The request did not finish. Try again." }));
    if (!result.ok) {
      setAccepting(false);
      toast({ title: "Couldn't accept the card", description: result.error, tone: "danger" });
      return;
    }
    // Kept busy: the success line takes the beat's place, then the flow moves on.
    setAccepted(true);
  }

  if (accepted) {
    return (
      <SuccessThenNext
        message="The alert is on. I do the same on your agent's runs."
        nextHref={nextHref}
      />
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <BeatTrail current={beat} onSelect={setBeat} />
      {/* Keyed: a new beat fades in, as a step does. */}
      <div key={beat} className="onboarding-beat flex flex-col gap-4">
        {beat === "finding" ? (
          <>
            <Claim>
              <ToolName>{finding.tool}</ToolName> keeps failing: {finding.claim}.
            </Claim>
            <Quiet>
              {finding.detail ? `${finding.detail} ` : null}I read every run of the agent, so nobody
              had to look for it.
            </Quiet>
            {timeline ? (
              <div className="flex flex-col gap-3">
                <Label>One of the runs behind it</Label>
                <RunTimeline timeline={timeline} compact />
                {traceHref ? <SampleLink href={traceHref}>Open this run</SampleLink> : null}
              </div>
            ) : null}
          </>
        ) : null}
        {beat === "fix" ? (
          fix ? (
            <>
              <Claim>{fix.title}</Claim>
              <Quiet>
                {fix.why}
                {fix.evidence ? ` Evidence: ${fix.evidence.toLowerCase()}.` : null}
              </Quiet>
              <div className="flex flex-col gap-3">
                <Label>The change, as a prompt for your coding agent</Label>
                <div className="overflow-hidden rounded-lg bg-rail">
                  <pre
                    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard.
                    tabIndex={0}
                    className="max-h-36 scroll-fade-b overflow-y-auto px-3 py-3 font-mono text-xs leading-5 break-words whitespace-pre-wrap text-fg-subtle outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset sm:p-4"
                  >
                    <code translate="no">{fix.prompt}</code>
                  </pre>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <CopyChangeButton text={fix.prompt} label="Copy prompt" variant="secondary" />
                  {fixHref ? <SampleLink href={fixHref}>Open this fix</SampleLink> : null}
                </div>
              </div>
            </>
          ) : (
            <p role="status" className="flex items-center gap-2.5 text-ui text-fg-muted">
              <DotLoader label="Reading the sample's runs for the fix" size="sm" />
              <span aria-hidden>
                I am still reading the sample’s runs. The fix shows here soon.
              </span>
            </p>
          )
        ) : null}
        {beat === "guard" ? (
          guard ? (
            <>
              <Claim>{guard.title}</Claim>
              <Quiet>{guard.summary}</Quiet>
              {guard.why ? <Quiet>{guard.why}</Quiet> : null}
              <Quiet>
                This is a card: how I propose a change. On your project, cards come to the Overview
                and to Slack, and nothing changes until you accept one.
              </Quiet>
            </>
          ) : (
            <Quiet>
              A fix that shipped needs a guard, so the problem does not come back unseen. On your
              project I propose one as a card, and nothing changes until you accept it.
            </Quiet>
          )
        ) : null}
      </div>
      <StepCta>
        {after ? (
          <Button variant="primary" onClick={() => setBeat(after)}>
            {after === "fix" ? "See the fix" : "See the guard"}
          </Button>
        ) : guard?.open ? (
          <Button variant="primary" loading={accepting} onClick={accept}>
            Accept the alert
          </Button>
        ) : (
          <Button variant="primary" onClick={() => router.push(nextHref)}>
            Continue
          </Button>
        )}
      </StepCta>
    </div>
  );
}

/** The three beats in a row: the ones passed go back, the current one is marked. */
function BeatTrail({
  current,
  onSelect,
}: {
  current: SampleBeat;
  onSelect: (beat: SampleBeat) => void;
}) {
  const at = SAMPLE_BEATS.indexOf(current);
  return (
    <ol className="flex items-center gap-3">
      {SAMPLE_BEATS.map((beat, index) => {
        const passed = index < at;
        const here = index === at;
        return (
          <li key={beat} className="flex min-w-0 flex-1 items-center gap-3 last:flex-none">
            <button
              type="button"
              onClick={() => onSelect(beat)}
              // A beat ahead opens with the step's action, in order.
              disabled={index > at}
              aria-current={here ? "step" : undefined}
              className={cn(
                "flex items-center gap-2 rounded-md text-xs font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-focus",
                here ? "text-fg" : passed ? "text-fg-muted hover:text-fg" : "text-fg-subtle",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "flex size-3.5 shrink-0 items-center justify-center rounded-full ring-1",
                  here ? "ring-accent" : passed ? "ring-success" : "ring-fg-faint",
                )}
              >
                {here ? <span className="size-2 rounded-full bg-accent" /> : null}
                {passed ? <Check strokeWidth={2.5} className="size-2.5 text-success" /> : null}
              </span>
              {SAMPLE_BEAT_LABEL[beat]}
            </button>
            {index < SAMPLE_BEATS.length - 1 ? (
              <span aria-hidden className="h-px min-w-4 flex-1 bg-line" />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

/** A beat's one claim: what was found, what to change, what guards it. */
function Claim({ children }: { children: ReactNode }) {
  return <p className="text-pretty text-ui font-medium text-fg">{children}</p>;
}

function Quiet({ children }: { children: ReactNode }) {
  return <p className="text-pretty text-sm text-fg-subtle">{children}</p>;
}

function Label({ children }: { children: ReactNode }) {
  return <p className="text-xs font-medium text-fg-subtle">{children}</p>;
}

function ToolName({ children }: { children: ReactNode }) {
  return (
    <code translate="no" className="font-mono text-[0.92em] [overflow-wrap:anywhere]">
      {children}
    </code>
  );
}

/** A link into the sample project, in a new tab: the flow stays where it is. */
function SampleLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      target="_blank"
      rel="noreferrer"
      className="self-start text-xs text-fg-muted underline decoration-line-strong underline-offset-4 hover:text-fg"
    >
      {children}
    </Link>
  );
}
