import type { ReactNode } from "react";
import { TraceComparePropertiesTable } from "@/components/console/traces/compare/TraceComparePropertiesTable";
import type { TraceComparisonSummary } from "@/lib/synthesis/traces/comparison";
import { formatCount } from "@/lib/synthesis/traces/format";

/** Compare's title, and the back link above it (to the traces list). */
export const TRACE_COMPARE_TITLE = "Compare traces";
export const TRACE_COMPARE_BACK_LABEL = "All traces";

export function TraceCompareView({
  left,
  right,
  leftTruncated,
  rightTruncated,
  spanLimit,
  spanComparison,
}: {
  left: TraceComparisonSummary;
  right: TraceComparisonSummary;
  leftTruncated: boolean;
  rightTruncated: boolean;
  spanLimit: number;
  spanComparison: ReactNode;
}) {
  const truncatedLabels = [leftTruncated ? "A" : null, rightTruncated ? "B" : null].filter(
    (label): label is string => label !== null,
  );

  return (
    <div className="flex flex-col gap-5">
      <TraceCompareHeader
        left={{ name: left.rootName, traceId: left.traceId }}
        right={{ name: right.rootName, traceId: right.traceId }}
      >
        {truncatedLabels.length > 0 && (
          <p className="mt-3 rounded-lg border border-accent-mark/35 bg-accent-mark/10 px-3 py-2 font-mono text-[11px] text-cream-dim">
            {truncatedLabels.length === 1 ? "Trace" : "Traces"} {truncatedLabels.join(" and ")}{" "}
            exceed
            {truncatedLabels.length === 1 ? "s" : ""} the {formatCount(spanLimit, "span")} load cap.
            Totals and statuses reflect loaded spans only.
          </p>
        )}
      </TraceCompareHeader>

      <TraceComparePropertiesTable left={left} right={right} />
      {spanComparison}
    </div>
  );
}

type Identity = { name: ReactNode; traceId: ReactNode };

/**
 * Compare's header: the eyebrow, the title, the two traces side by side and one line, then what
 * the page adds below it (the load-cap notice). Drawn by the page and by its skeleton, which
 * passes a `TextPlaceholder` for each trace's name and id and does not enter with the cards.
 */
export function TraceCompareHeader({
  left,
  right,
  enter = true,
  children,
}: {
  left: Identity;
  right: Identity;
  enter?: boolean;
  children?: ReactNode;
}) {
  return (
    <header className={enter ? "pixel-header card-enter" : "pixel-header"}>
      <div className="eyebrow">Trace comparison</div>
      <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-cream">
        {TRACE_COMPARE_TITLE}
      </h1>
      <div className="mt-3 grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
        <TraceIdentity trace={left} align="left" />
        <span
          className="mx-auto grid size-8 place-items-center rounded-full border border-violet/25 bg-violet/10 font-mono text-xs text-violet"
          aria-hidden
        >
          ↔
        </span>
        <TraceIdentity trace={right} align="right" />
      </div>
      <p className="mt-3 max-w-3xl text-sm text-warm-muted">
        Compare trace-level telemetry across two selected runs.
      </p>
      {children}
    </header>
  );
}

function TraceIdentity({ trace, align }: { trace: Identity; align: "left" | "right" }) {
  return (
    <div className={align === "right" ? "sm:text-right" : undefined}>
      <span className="font-mono text-[10px] uppercase tracking-[0.09em] text-violet">
        Trace {align === "left" ? "A" : "B"}
      </span>
      <h2 className="mt-1 truncate font-display text-xl font-semibold tracking-tight text-cream">
        {trace.name}
      </h2>
      <p
        className="mt-1 truncate font-mono text-[10px] text-warm-muted/65"
        title={typeof trace.traceId === "string" ? trace.traceId : undefined}
      >
        {trace.traceId}
      </p>
    </div>
  );
}
