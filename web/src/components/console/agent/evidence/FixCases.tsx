import { cn } from "@ratel/design-system/cn";
import {
  type FixCardCellState,
  type FixCardVisual,
  type FixEvalResult,
  liveShown,
} from "@/lib/views/fix-requests/card-visual";

/**
 * The test of a fix on its card, case by case: what the fix broke and what it helped come first
 * (the order of `cells`), and the last place counts the rest. How many of them pass is the picture
 * of the message. What still needs attention, and what the live runs say, are lines under them.
 */

/** Three columns of four rows, the last place for the rest; two columns on a narrow card. */
const PLACES = 12;

const CASE: Record<FixCardCellState, { dot: string; words: string; label: string }> = {
  regressed: { dot: "bg-danger", words: "text-fg", label: "regressed" },
  fixed: { dot: "bg-success", words: "text-fg", label: "fixed" },
  pass: { dot: "bg-fg/35", words: "text-fg-subtle", label: "passes before and after" },
  fail: {
    dot: "border border-fg/50 bg-transparent",
    words: "text-fg-subtle",
    label: "fails before and after",
  },
  invalid: {
    dot: "border border-dashed border-fg/50 bg-transparent",
    words: "text-fg-subtle",
    label: "gave no valid result",
  },
};

export function FixCases({ fix, result }: { fix: FixCardVisual; result: FixEvalResult }) {
  const { cells, total, fixed, regressed } = result;
  const live = liveShown(fix);
  const attention = fix.stage.tone === "ready" ? [] : fix.attention;
  // Each line under the cases takes the room of a row of them.
  const lines = (live ? 1 : 0) + Math.min(attention.length, 2);
  const places = PLACES - Math.min(lines, 2) * 3;
  const shown = cells.slice(0, total > places ? places - 1 : places);
  const rest = total - shown.length;
  return (
    <div className="flex flex-col gap-2" data-fix-card-face={fix.stage.code}>
      <p className="flex flex-wrap justify-between gap-x-4 text-ui" title={result.caption}>
        <span className="text-fg-subtle">
          {total} {total === 1 ? "case" : "cases"}, replayed with the fix
        </span>
        {fixed === null ? null : (
          <span className="font-medium text-fg tabular-nums">
            {fixed} fixed, {regressed ?? 0} regressed
          </span>
        )}
      </p>
      <ul
        aria-label="Each case"
        className="grid grid-cols-2 gap-x-5 @min-[520px]/split:grid-cols-3"
        data-fix-card-eval
      >
        {shown.map((cell, index) => (
          <li
            // Cases have no id here, and two can have one name: the order is `card-visual.ts`'s.
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list per render.
            key={index}
            className={cn("flex h-6.5 min-w-0 items-center gap-2 text-ui", CASE[cell.state].words)}
            data-cell={cell.state}
          >
            <span
              aria-hidden
              className={cn("size-1.5 shrink-0 rounded-full", CASE[cell.state].dot)}
            />
            <span className="truncate" title={`${cell.name}: ${CASE[cell.state].label}`}>
              {cell.name}
            </span>
            <span className="sr-only">: {CASE[cell.state].label}</span>
          </li>
        ))}
        {rest > 0 ? (
          <li className="flex h-6.5 items-center text-ui text-fg-subtle tabular-nums">
            and {rest} more
          </li>
        ) : null}
      </ul>
      {live ? (
        <p className="truncate text-xs text-fg-subtle" data-fix-card-live>
          {live.label}: <span className="font-medium text-fg">{live.display}</span> ({live.caption})
        </p>
      ) : null}
      {attention.slice(0, 2).map((text, index) => (
        <p
          key={text}
          className="flex items-center gap-2 text-xs text-fg-muted"
          data-fix-card-attention
        >
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
          <span className="min-w-0 truncate" title={text}>
            {text}
          </span>
          {index === 1 && attention.length > 2 ? (
            <span className="shrink-0 text-fg-subtle">and {attention.length - 2} more</span>
          ) : null}
        </p>
      ))}
    </div>
  );
}
