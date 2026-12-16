import { cn } from "@ratel/design-system/cn";
import { Sparkline } from "@/components/console/health/primitives/Sparkline";
import type {
  FixCardCellState,
  FixCardTone,
  FixCardVisual,
  FixEvalResult,
  FixLiveMetric,
} from "@/lib/views/fix-requests/card-visual";

/**
 * The face of a card that asks about one fix (RTL-2306, `fixRequests`): two columns, kept apart and
 * each labeled with its source. Left, what happens in the agent's runs now (a live metric with its
 * 7-day trend). Right, the fix tested on a set of cases (passes before and after, and one cell per
 * case). A blocked fix says what needs attention under them. A column with no data is left out:
 * no empty chart.
 */

/** The stage word's color, at the end of the card's first line. */
export const FIX_STAGE_TONE: Record<FixCardTone, string> = {
  ready: "text-success",
  attention: "text-warning",
  progress: "text-fg-muted",
  quiet: "text-fg-subtle",
};

const CELL: Record<FixCardCellState, { className: string; label: string }> = {
  fixed: { className: "bg-success", label: "fixed" },
  regressed: { className: "bg-danger", label: "regressed" },
  pass: { className: "bg-success/45", label: "passed before and after" },
  fail: { className: "bg-fg/15", label: "failed before and after" },
  invalid: { className: "border border-dashed border-fg/30", label: "no valid result" },
};

export function FixCardFace({ fix, wide }: { fix: FixCardVisual; wide: boolean }) {
  const columns = [fix.live, fix.eval].filter(Boolean).length;
  return (
    <div className="flex flex-col gap-2.5" data-fix-card-face={fix.stage.code}>
      {columns > 0 ? (
        <div
          className={cn(
            "grid gap-4 rounded-lg bg-fg/[0.03] px-3.5 py-3",
            columns === 2 && wide && "sm:grid-cols-2 sm:gap-0 sm:divide-x sm:divide-line",
          )}
        >
          {fix.live ? <LiveColumn live={fix.live} padded={columns === 2 && wide} /> : null}
          {fix.eval ? <EvalColumn result={fix.eval} padded={columns === 2 && wide} /> : null}
        </div>
      ) : null}
      {fix.attention.length > 0 && fix.stage.tone !== "ready" ? (
        <ul className="flex flex-col gap-0.5 text-xs text-fg-muted" data-fix-card-attention>
          {fix.attention.slice(0, 2).map((text) => (
            <li key={text} className="flex gap-1.5">
              <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-warning" />
              <span className="line-clamp-2">{text}</span>
            </li>
          ))}
          {fix.attention.length > 2 ? (
            <li className="pl-3 text-fg-subtle">
              {fix.attention.length - 2} more in the fix panel
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}

/** Live runs: the figure, its label and source, and the trend when the fix has a series. */
function LiveColumn({ live, padded }: { live: FixLiveMetric; padded: boolean }) {
  const values = live.points?.map((point) => point.value) ?? [];
  const trend = values.length > 1 && values.some((value) => value > 0);
  return (
    <section
      aria-label={`${live.caption}: ${live.label}`}
      className={cn("flex min-w-0 flex-col gap-1", padded && "sm:pr-4")}
      data-fix-card-live
    >
      <p className="truncate text-xs text-fg-muted" title={live.label}>
        {live.label}
      </p>
      <div className="flex items-end justify-between gap-3">
        <p className="text-xl font-semibold tracking-tight text-fg tabular-nums">{live.display}</p>
        {trend ? (
          <span
            className="text-accent-mark"
            role="img"
            aria-label={`Per day: ${values.join(", ")}`}
          >
            <Sparkline data={values} color="currentColor" width={112} height={30} />
          </span>
        ) : null}
      </div>
      <p className="text-xs text-fg-subtle">{live.caption}</p>
    </section>
  );
}

/** Eval: passes before → after of the total, one cell per case, and the fixed and regressed counts. */
function EvalColumn({ result, padded }: { result: FixEvalResult; padded: boolean }) {
  return (
    <section
      aria-label={`${result.caption}: ${result.before} to ${result.after} of ${result.total} passed`}
      className={cn("flex min-w-0 flex-col gap-1", padded && "sm:pl-4")}
      data-fix-card-eval
    >
      <p className="truncate text-xs text-fg-muted" title={result.caption}>
        {result.caption} · Cases passed
      </p>
      <p className="text-xl font-semibold tracking-tight text-fg tabular-nums">
        {result.before} <span className="text-fg-subtle">→</span> {result.after}
        <span className="text-sm font-normal text-fg-subtle"> / {result.total}</span>
      </p>
      {result.cells.length > 0 ? (
        <ul className="flex flex-wrap items-center gap-[3px]" aria-label="Each case">
          {result.cells.map((cell, index) => (
            <li
              // Cells have no id of their own: the order is the sort of `card-visual.ts`.
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list per render.
              key={index}
              title={`${cell.name}: ${CELL[cell.state].label}`}
              className={cn("size-2.5 rounded-[2px]", CELL[cell.state].className)}
              data-cell={cell.state}
            />
          ))}
          {result.more > 0 ? (
            <li className="pl-1 text-[11px] text-fg-subtle tabular-nums">+{result.more}</li>
          ) : null}
        </ul>
      ) : null}
      {result.fixed !== null ? (
        <p className="text-xs tabular-nums">
          <span className="font-medium text-success">{result.fixed} fixed</span>
          <span className="text-fg-subtle"> · </span>
          <span className={result.regressed ? "font-medium text-danger" : "text-fg-muted"}>
            {result.regressed ?? 0} regressed
          </span>
        </p>
      ) : (
        <p className="text-xs text-fg-subtle">Replayed with the fix, not run live</p>
      )}
    </section>
  );
}
