"use client";

import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { DotLoader } from "@ratel/design-system/dot-matrix";
import { ArrowDown, BellRing, Check, CircleX, Wrench } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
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
 * The sample step: what Ratel does, in three beats on an example agent, each shown and not told.
 * Find: the share of a tool's calls that fail, as one big number over a thin bar, and one run
 * behind it as the trace page draws it. Fix: the failing call, an arrow, and the change Ratel
 * writes for it. Guard: the alert that watches it from then on, as its name and its rule. The
 * beats explain; nothing is made and nothing is asked: Next, Next, then the flow goes on. The
 * beat's action is the step's action (`StepCta`); the beats above it go back.
 */
export function SampleLoop({
  finding,
  timeline,
  fix,
  guard,
  nextHref,
}: {
  finding: SampleFinding;
  /** One run with a failed call of the tool, as the trace page draws it. */
  timeline: RunTimelineModel | null;
  /** Null while the sample's first reading is still being made. */
  fix: SampleFix | null;
  /** Null when the card cannot be read: the beat then says it in a line. */
  guard: SampleGuard | null;
  nextHref: string;
}) {
  const router = useRouter();
  const [beat, setBeat] = useState<SampleBeat>("finding");
  useRefreshWhile(beat === "fix" && fix === null);
  const after = beatAfter(beat);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        {/* Said once, above the beats: what follows is an example, not the person's agent. */}
        <p className="text-xs font-medium tracking-wider text-fg-subtle uppercase">Example agent</p>
        <BeatTrail current={beat} onSelect={setBeat} />
      </div>
      {/* Keyed: a new beat fades in, as a step does. */}
      <div key={beat} className="onboarding-beat flex flex-col gap-5">
        {beat === "finding" ? (
          <>
            <div className="flex flex-col gap-3">
              <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="font-display text-5xl font-semibold tracking-tight text-fg tabular-nums">
                  {finding.share}%
                </span>
                <span className="text-ui text-fg-muted">
                  of <ToolName>{finding.tool}</ToolName> calls fail
                </span>
              </p>
              {/* The same share as a bar: the failed calls among all of them. */}
              <div aria-hidden className="h-1 w-full overflow-hidden rounded-full bg-line/60">
                <div
                  className="h-full rounded-full bg-danger"
                  style={{ width: `${Math.min(100, finding.share)}%` }}
                />
              </div>
            </div>
            {timeline ? <RunTimeline timeline={timeline} compact summary={false} /> : null}
          </>
        ) : null}
        {beat === "fix" ? (
          fix ? (
            // The problem, an arrow, the change: read top to bottom without a sentence.
            <div className="flex flex-col items-stretch gap-2">
              <BeatRow
                tone="danger"
                icon={<CircleX aria-hidden strokeWidth={1.75} className="size-4 text-danger" />}
                title={<ToolName>{finding.tool}</ToolName>}
                detail={`${finding.share}% of calls fail`}
              />
              <ArrowDown aria-hidden className="size-4 self-center text-fg-subtle" />
              <BeatRow
                icon={<Wrench aria-hidden strokeWidth={1.75} className="size-4 text-success" />}
                title={fix.title}
                detail="A prompt for your coding agent"
              />
            </div>
          ) : (
            <p role="status" className="flex items-center gap-2.5 text-ui text-fg-muted">
              <DotLoader label="Reading the sample's runs for the fix" size="sm" />
              <span aria-hidden>Reading the sample’s runs…</span>
            </p>
          )
        ) : null}
        {beat === "guard" ? (
          <BeatRow
            icon={<BellRing aria-hidden strokeWidth={1.75} className="size-4 text-fg-subtle" />}
            title={guard?.title ?? "An alert watches the fix"}
            detail={guard?.rule ?? null}
          />
        ) : null}
      </div>
      <StepCta>
        <Button variant="primary" onClick={() => (after ? setBeat(after) : router.push(nextHref))}>
          {after ? "Next" : "Continue"}
        </Button>
      </StepCta>
    </div>
  );
}

/** One thing of a beat as a row: its mark, its name and a few words under it. */
function BeatRow({
  icon,
  title,
  detail,
  tone,
}: {
  icon: ReactNode;
  title: ReactNode;
  detail: string | null;
  tone?: "danger";
}) {
  return (
    <div
      className={cn(
        "flex items-start gap-3 rounded-xl px-4 py-3 ring-1",
        tone === "danger" ? "ring-danger/40" : "ring-line/40",
      )}
    >
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="text-ui font-medium text-fg [overflow-wrap:anywhere]">{title}</p>
        {detail ? <p className="text-xs text-fg-subtle">{detail}</p> : null}
      </div>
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

function ToolName({ children }: { children: ReactNode }) {
  return (
    <code translate="no" className="font-mono text-[0.92em] [overflow-wrap:anywhere]">
      {children}
    </code>
  );
}
