import { StatusDot } from "@ratel/design-system/badge";
import { Disclosure } from "@ratel/design-system/disclosure";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { fmtCost } from "@/lib/platform/format";
import { formatDuration, formatPercent, MISSING } from "@/lib/synthesis/traces/v2/format";
import type { ArmView, CaseLink, Separation } from "@/lib/views/harness/page-model";

const VERDICT_TONE: Record<Separation, "success" | "danger" | "neutral"> = {
  better: "success",
  worse: "danger",
  close: "neutral",
};

/** One arm: its pass rate with the interval, its cost and time, and the cases that it changed. */
export function ArmCard({ arm }: { arm: ArmView }) {
  return (
    <section
      aria-label={arm.title}
      data-arm={arm.arm}
      className="flex min-w-0 flex-col gap-4 rounded-lg border border-line bg-raised p-4 shadow-card"
    >
      <div>
        <h3 className="text-sm font-semibold text-fg">{arm.title}</h3>
        <p className="text-xs text-fg-subtle">{arm.what}</p>
      </div>
      {arm.state === "scored" ? <Score arm={arm} /> : <NoScore arm={arm} />}
    </section>
  );
}

function NoScore({ arm }: { arm: ArmView }) {
  const word =
    arm.state === "running"
      ? "Scoring"
      : arm.state === "failed"
        ? "Could not be scored"
        : "No score";
  return (
    <div className="flex flex-col gap-1">
      <StatusDot tone={arm.state === "failed" ? "danger" : "neutral"} label={word} />
      {arm.message ? <p className="text-xs text-fg-subtle">{arm.message}</p> : null}
    </div>
  );
}

function Score({ arm }: { arm: ArmView }) {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <p className="numeral text-fg">{formatPercent(arm.passRate)}</p>
        <p className="text-xs text-fg-muted">
          {arm.passed} of {arm.scored} cases passed
        </p>
        {arm.interval ? <Interval rate={arm.passRate ?? 0} {...arm.interval} /> : null}
        {arm.invalid > 0 ? (
          <p className="text-xs text-fg-subtle">
            {arm.invalid} more could not be scored and {arm.invalid === 1 ? "is" : "are"} not in the
            rate.
          </p>
        ) : null}
      </div>
      <dl className="grid grid-cols-2 gap-2 text-ui">
        <div>
          <dt className="text-xs text-fg-subtle">Cost per answer</dt>
          <dd className="text-fg tabular-nums">
            {arm.costUsd === null ? MISSING : fmtCost(arm.costUsd)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-fg-subtle">Time per answer</dt>
          <dd className="text-fg tabular-nums">{formatDuration(arm.latencyMs)}</dd>
        </div>
      </dl>
      {arm.verdict ? (
        <p className="text-ui text-fg" data-verdict={arm.verdict.kind}>
          <StatusDot
            tone={VERDICT_TONE[arm.verdict.kind]}
            label={arm.verdict.text}
            className="items-start text-fg [&>span]:mt-1.5"
          />
        </p>
      ) : null}
      {arm.arm === "baseline" ? null : (
        <div className="flex flex-col gap-2">
          <Cases title="Regressed" cases={arm.worse} open />
          <Cases title="Improved" cases={arm.better} />
        </div>
      )}
      {arm.evalRunHref ? (
        <Link
          href={arm.evalRunHref}
          className="mt-auto inline-flex items-center gap-1 self-start rounded-md text-xs text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
        >
          See each answer
          <ArrowUpRight aria-hidden className="size-3" />
        </Link>
      ) : null}
    </>
  );
}

/** Where the true pass rate can be: the bar is the 95% interval, the line in it the measured rate. */
function Interval({ rate, low, high }: { rate: number; low: number; high: number }) {
  return (
    <div className="flex flex-col gap-1" data-interval="">
      <div aria-hidden className="relative h-1.5 rounded-full bg-selected">
        <div
          className="absolute inset-y-0 rounded-full bg-fg-faint"
          style={{ left: `${low * 100}%`, width: `${(high - low) * 100}%` }}
        />
        <div className="absolute -inset-y-0.5 w-0.5 bg-fg" style={{ left: `${rate * 100}%` }} />
      </div>
      <p className="text-xs text-fg-subtle tabular-nums">
        95% interval: {formatPercent(low)} to {formatPercent(high)}
      </p>
    </div>
  );
}

function Cases({
  title,
  cases,
  open = false,
}: {
  title: string;
  cases: readonly CaseLink[];
  open?: boolean;
}) {
  if (cases.length === 0) return <p className="text-xs text-fg-subtle">{title}: no case</p>;
  return (
    <Disclosure title={`${title} (${cases.length})`} defaultOpen={open}>
      <ul className="flex flex-col gap-2" data-cases={title.toLowerCase()}>
        {cases.map(({ id, href, ask }) => (
          <li key={id} className="min-w-0 text-xs">
            <Link
              href={href}
              className="line-clamp-3 rounded-md text-fg-muted outline-none hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus"
            >
              {ask}
            </Link>
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}
