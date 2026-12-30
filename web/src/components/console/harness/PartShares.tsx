import { StatusDot } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import { Callout } from "@ratel/design-system/states";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { ChangeView, PartShareView, SharesView } from "@/lib/views/harness/shares-view";
import { RefreshWhileMeasuring } from "./MeasureSharesDialog";

const LINK =
  "rounded-md font-medium text-fg outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus";
const CANNOT_TELL = "The test cannot tell this from 0.";

/**
 * What each part adds to the overall score, on the home of Harness. `start` measures it. It is absent
 * until a part has an improved version.
 */
export function PartShares({ shares, start }: { shares: SharesView; start: ReactNode }) {
  const { result, gains, next, running, problem, canMeasure } = shares;
  if (!result && gains.length === 0 && !running && !problem) return null;
  return (
    <section
      aria-label="What each part adds"
      data-shares={result ? "measured" : "gains"}
      className="flex flex-col gap-4 rounded-lg border border-line bg-raised p-5 shadow-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <h2 className="text-sm font-semibold text-fg">What each part adds</h2>
        {canMeasure ? start : null}
      </div>
      {running ? (
        <>
          <StatusDot tone="info" label={running} />
          <RefreshWhileMeasuring />
        </>
      ) : null}
      {problem ? (
        <Callout tone="warning" title="The last measurement has no result">
          {problem}
        </Callout>
      ) : null}
      {result?.stale ? (
        <Callout tone="warning" title="Out of date">
          {result.stale.replace(/^Out of date: t/, "T")} Measure again.
        </Callout>
      ) : null}
      {result ? <Result result={result} /> : null}
      {gains.map(({ title, href, text }) => (
        <p key={href} className="flex flex-wrap gap-x-3 text-ui">
          <Link href={href} className={cn(LINK, "w-28")}>
            {title}
          </Link>
          <span className="text-fg-muted tabular-nums">{text}</span>
        </p>
      ))}
      {next ? <p className="max-w-3xl text-ui text-fg-subtle">{next}</p> : null}
    </section>
  );
}

function Result({ result }: { result: NonNullable<SharesView["result"]> }) {
  const { before, after, summary, gain, parts, versions, about, stale } = result;
  // One scale for all bars, with 0 on it.
  const all = parts.flatMap(({ share, onTop }) => [share.low, share.high, onTop.low, onTop.high]);
  const scale = { from: Math.min(0, ...all), to: Math.max(1, ...all) };
  return (
    <div className={cn("flex flex-col gap-4", stale && "opacity-70")}>
      <p className="sr-only">{summary}</p>
      <div className="grid items-start gap-x-10 gap-y-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,2.4fr)]">
        <div className="flex flex-col gap-1">
          <h3 className="text-xs text-fg-subtle">Overall score</h3>
          <p className="flex items-center gap-2.5">
            <span className="numeral text-fg-muted">
              <span className="sr-only">Before </span>
              {before}
            </span>
            <ArrowRight aria-hidden className="size-5 text-fg-subtle" />
            <span className="numeral-lg text-fg">
              <span className="sr-only">after </span>
              {after}
            </span>
          </p>
          <p className="text-sm font-semibold text-fg">{gain.text}</p>
          <p className="text-xs text-fg-subtle tabular-nums">
            95% interval {gain.interval}
            {gain.proven ? "" : `. ${CANNOT_TELL}`}
          </p>
        </div>
        <div className="flex flex-col gap-4">
          {parts.map((one) => (
            <PartRow key={one.part} one={one} scale={scale} />
          ))}
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-t border-line pt-4 md:grid-cols-4">
        {versions.map(({ name, rate, count }) => (
          <div key={name} className="min-w-0">
            <dt className="text-xs text-fg-subtle">{name}</dt>
            <dd className="text-sm font-medium text-fg tabular-nums">
              {rate} <span className="text-xs font-normal text-fg-muted">{count}</span>
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-fg-subtle">{about}</p>
    </div>
  );
}

type Scale = { from: number; to: number };

function PartRow({ one, scale }: { one: PartShareView; scale: Scale }) {
  const { part, title, href, share, onTop } = one;
  return (
    <div className="flex flex-col gap-1.5" data-share={part}>
      <Line
        name={
          <Link href={href} className={LINK}>
            {title}
          </Link>
        }
        change={share}
        scale={scale}
        strong
      />
      <Line name={onTop.label} change={onTop} scale={scale} />
    </div>
  );
}

/** One change with its interval: the bar is the change, and the thin line is where it can be. */
function Line({
  name,
  change,
  scale,
  strong = false,
}: {
  name: ReactNode;
  change: ChangeView;
  scale: Scale;
  strong?: boolean;
}) {
  const at = (points: number) => ((points - scale.from) / (scale.to - scale.from)) * 100;
  const span = (from: number, to: number) => ({
    left: `${at(Math.min(from, to))}%`,
    width: `${Math.abs(at(to) - at(from))}%`,
  });
  const { points, low, high, proven, text, interval } = change;
  return (
    <div className="grid items-center gap-x-4 gap-y-1 text-ui sm:grid-cols-[12rem_minmax(0,1fr)_13rem]">
      <span className={strong ? "text-fg" : "text-xs text-fg-muted"}>{name}</span>
      <span aria-hidden className={cn("relative hidden sm:block", strong ? "h-4" : "h-3")}>
        <span className="absolute inset-y-0 w-px bg-line-strong" style={{ left: `${at(0)}%` }} />
        <span
          className={cn(
            "absolute rounded-xs",
            strong ? "inset-y-1" : "inset-y-1",
            !proven ? "bg-fg-faint" : points < 0 ? "bg-danger" : "bg-success",
          )}
          style={span(0, points)}
        />
        <span
          className="absolute top-1/2 h-px -translate-y-1/2 bg-fg-muted"
          style={span(low, high)}
        />
      </span>
      <span className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
        <span
          className={cn(
            strong ? "text-sm font-semibold" : "text-xs font-medium",
            !proven ? "text-fg-muted" : points < 0 ? "text-danger" : "text-success",
          )}
        >
          {text}
        </span>
        <span className="text-xs text-fg-subtle">{interval}</span>
        {proven ? null : <span className="text-xs text-fg-subtle">{CANNOT_TELL}</span>}
      </span>
    </div>
  );
}

/** The share of one part, on its own page. */
export function PartShare({ shares, part }: { shares: SharesView; part: string }) {
  const found = shares.result?.parts.find((one) => one.part === part);
  if (!found || !shares.result) return null;
  const { share, onTop } = found;
  const { before, after, stale } = shares.result;
  return (
    <p className="max-w-4xl text-ui text-fg-muted" data-part-share="">
      Its share of the overall score ({before} to {after}):{" "}
      <span className="font-medium text-fg">{share.text}</span> ({share.interval}).{" "}
      {share.proven ? "" : `${CANNOT_TELL} `}
      {onTop.label}: {onTop.text} ({onTop.interval}). {onTop.proven ? "" : `${CANNOT_TELL} `}
      {stale}
    </p>
  );
}
