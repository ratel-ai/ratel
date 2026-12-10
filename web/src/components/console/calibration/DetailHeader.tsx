import type { ReactNode } from "react";
import { BackLink } from "@/components/console/traces/compare/BackLink";

/** The calibration detail's back link: both of its layouts (generic and ranking) go back there. */
export const CALIBRATION_BACK_LABEL = "All calibration experiments";

/** The mismatch browser's eyebrow. */
export const MISMATCHES_EYEBROW = "Calibration mismatches";

/** The selection inspector's eyebrow. */
export const SELECTION_EYEBROW = "Selection inspector";

const TITLE = {
  display: "mt-1.5 break-words font-display text-2xl font-bold tracking-tight text-cream",
  mono: "mt-1.5 break-all font-mono text-lg font-semibold tracking-tight text-cream",
} as const;

/**
 * The header of a calibration detail page (an experiment, a selection): back to the list it came
 * from, the eyebrow and what sits beside it, the title, one line of counts, and the controls on
 * the right. Drawn by the page and by its skeleton, which passes no `back.href` (no link before the
 * page knows its project) and a `TextPlaceholder` where the words are data.
 */
export function DetailHeader({
  back,
  eyebrow,
  beside,
  title,
  titleStyle = "display",
  summary,
  actions,
  enter = true,
}: {
  back: { label: ReactNode; href?: string };
  eyebrow: ReactNode;
  /** Beside the eyebrow: a badge, a timestamp. */
  beside?: ReactNode;
  title: ReactNode;
  titleStyle?: keyof typeof TITLE;
  summary?: ReactNode;
  actions?: ReactNode;
  /** The page's header enters with the cards; a skeleton's holds still. */
  enter?: boolean;
}) {
  return (
    <div
      className={`pixel-header flex flex-wrap items-start justify-between gap-4${enter ? " card-enter" : ""}`}
    >
      <div className="min-w-0">
        <BackLink href={back.href}>{back.label}</BackLink>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="eyebrow">{eyebrow}</span>
          {beside}
        </div>
        <h1 className={TITLE[titleStyle]}>{title}</h1>
        {summary ? (
          <p className="mt-1.5 break-words text-sm text-warm-muted [overflow-wrap:anywhere]">
            {summary}
          </p>
        ) : null}
      </div>
      {actions}
    </div>
  );
}
