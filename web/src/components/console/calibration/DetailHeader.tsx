import type { ReactNode } from "react";
import { BackLink } from "@/components/console/traces/compare/BackLink";

/** The calibration detail's back link: both of its layouts (generic and ranking) go back there. */
export const CALIBRATION_BACK_LABEL = "All calibration experiments";

/** The calibration detail's eyebrow, by layout: span aggregates, or ranking-shadow comparisons. */
export const CALIBRATION_EYEBROW = {
  generic: "Calibration experiment",
  ranking: "Calibration comparison",
} as const;

/** The mismatch browser's eyebrow. */
export const MISMATCHES_EYEBROW = "Calibration mismatches";

/** The selection inspector's eyebrow. */
export const SELECTION_EYEBROW = "Selection inspector";

const TITLE = {
  display: "mt-1.5 break-words font-display text-2xl font-bold tracking-tight text-cream",
  mono: "mt-1.5 break-all font-mono text-lg font-semibold tracking-tight text-cream",
} as const;

/**
 * The header of a calibration detail page (an experiment, its mismatches, a selection): back to
 * the list it came from, the eyebrow and what sits beside it, the title, one line of counts, and
 * the controls on the right. The page draws it outside its Suspense, so it shows on the click;
 * each slot that is data (the back link's address, the counts, the controls) is a small Suspense
 * of its own, a `TextPlaceholder` or `Skeleton` until it lands. It holds still: no entrance.
 */
export function DetailHeader({
  back,
  eyebrow,
  beside,
  eyebrowRow,
  title,
  titleStyle = "display",
  summary,
  actions,
}: {
  /** The back link (`DetailBackLink`), or a Suspense around it while its address is read. */
  back: ReactNode;
  eyebrow?: ReactNode;
  /** Beside the eyebrow: a badge, a timestamp. */
  beside?: ReactNode;
  /**
   * The whole eyebrow line (`DetailEyebrow`), in place of `eyebrow` and `beside`: for a page whose
   * eyebrow and badge come from one read, in one Suspense.
   */
  eyebrowRow?: ReactNode;
  title: ReactNode;
  titleStyle?: keyof typeof TITLE;
  summary?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="pixel-header flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        {back}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {eyebrowRow ?? <DetailEyebrow eyebrow={eyebrow} beside={beside} />}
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

/** Back to the list a detail came from: plain text until its address is known. */
export function DetailBackLink({ href, children }: { href?: string | null; children: ReactNode }) {
  return <BackLink href={href ?? undefined}>{children}</BackLink>;
}

/** The eyebrow, and what sits beside it (a badge, a timestamp). */
export function DetailEyebrow({ eyebrow, beside }: { eyebrow: ReactNode; beside?: ReactNode }) {
  return (
    <>
      <span className="eyebrow">{eyebrow}</span>
      {beside}
    </>
  );
}
