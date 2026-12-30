"use client";

import { cn } from "@ratel/design-system/cn";
import { SplitCardEvidence } from "@ratel/design-system/split-card";
import { ArrowDown, BellRing, CircleX, ScanSearch, Wrench } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import {
  SAMPLE_BEAT_LABEL,
  SAMPLE_BEATS,
  SAMPLE_EXAMPLE,
  type SampleBeat,
} from "@/lib/console/onboarding/flow/sample-example";
import { useSetupBody } from "./parts";

/**
 * "See how I work": what Ratel does, in three beats on an example agent (`SAMPLE_EXAMPLE`): it finds
 * a failure, it proposes the fix and it guards the fix. The figures are of the example, and the
 * card says so. The person goes through them; nothing moves on its own.
 */
export function HowIWork() {
  const room = useSetupBody();
  const [beat, setBeat] = useState<SampleBeat>("finding");
  const id = useId();
  return (
    <SplitCardEvidence
      icon={<ScanSearch strokeWidth={1.5} />}
      title="What I do"
      fact="An example, not your data"
      footer={
        <div role="tablist" aria-label="What I do" className="grid w-full grid-cols-3 gap-3">
          {SAMPLE_BEATS.map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              id={`${id}-${name}`}
              aria-selected={name === beat}
              aria-controls={`${id}-panel`}
              tabIndex={name === beat ? 0 : -1}
              onClick={() => setBeat(name)}
              onKeyDown={(event) => {
                const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
                if (step === 0) return;
                event.preventDefault();
                const next = SAMPLE_BEATS.at(
                  (SAMPLE_BEATS.indexOf(name) + step) % SAMPLE_BEATS.length,
                );
                if (!next) return;
                setBeat(next);
                document.getElementById(`${id}-${next}`)?.focus();
              }}
              className={cn(
                "flex flex-col gap-2 rounded-sm py-1 text-left text-ui font-medium outline-none transition-colors duration-120 focus-visible:ring-2 focus-visible:ring-focus",
                name === beat ? "text-fg" : "text-fg-subtle hover:text-fg",
              )}
            >
              {SAMPLE_BEAT_LABEL[name]}
              <span
                aria-hidden
                className={cn(
                  "h-0.5 w-full rounded-full transition-colors duration-200 motion-reduce:transition-none",
                  name === beat ? "bg-brand-cream" : "bg-mark-track",
                )}
              />
            </button>
          ))}
        </div>
      }
    >
      <div
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-${beat}`}
        className={cn("flex flex-col gap-6", room.centered)}
      >
        <Beat beat={beat} />
      </div>
    </SplitCardEvidence>
  );
}

function Beat({ beat }: { beat: SampleBeat }) {
  const { tool, share, failures, calls, fix, guard } = SAMPLE_EXAMPLE;
  switch (beat) {
    case "finding":
      return (
        <>
          <Lead>I read each run and find what goes wrong.</Lead>
          <div className="flex flex-col gap-3">
            <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="numeral-lg text-fg">{share}%</span>
              <span className="text-ui text-fg-muted">
                of <Tool>{tool}</Tool> calls fail
              </span>
            </p>
            <span aria-hidden className="flex h-1.5 overflow-clip rounded-full bg-mark-track">
              <span className="rounded-full bg-danger" style={{ width: `${share}%` }} />
            </span>
            <p className="text-xs text-fg-subtle">
              {failures} of {calls} calls
            </p>
          </div>
        </>
      );
    case "fix":
      return (
        <>
          <Lead>I propose the change that fixes it.</Lead>
          <div className="flex flex-col gap-2.5">
            <Row
              icon={<CircleX strokeWidth={1.5} className="text-danger" />}
              title={<Tool>{tool}</Tool>}
            >
              {fix.problem}
            </Row>
            <ArrowDown aria-hidden className="ml-px size-4 text-fg-faint" />
            <Row icon={<Wrench strokeWidth={1.5} className="text-success" />} title={fix.title}>
              {fix.how}
            </Row>
          </div>
        </>
      );
    case "guard":
      return (
        <>
          <Lead>I watch it from then on, so it does not come back.</Lead>
          <Row icon={<BellRing strokeWidth={1.5} className="text-fg-subtle" />} title={guard.title}>
            {guard.rule}
          </Row>
        </>
      );
  }
}

function Lead({ children }: { children: ReactNode }) {
  return <p className="max-w-md text-xl leading-7 text-balance text-fg">{children}</p>;
}

function Row({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start gap-3">
      <span aria-hidden className="mt-0.5 shrink-0 [&_svg]:size-4.5">
        {icon}
      </span>
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="text-sm font-medium text-fg [overflow-wrap:anywhere]">{title}</p>
        <p className="text-ui text-pretty text-fg-subtle">{children}</p>
      </div>
    </div>
  );
}

function Tool({ children }: { children: ReactNode }) {
  return (
    <code translate="no" className="font-mono text-[0.92em] text-fg [overflow-wrap:anywhere]">
      {children}
    </code>
  );
}
