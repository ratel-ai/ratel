import { cn } from "@ratel/design-system/cn";
import type { ComponentProps, ReactNode } from "react";
import { figureParts } from "@/lib/views/home/evidence-reading";

/**
 * The frame of a card's evidence in the deck: type, space and thin lines on the page's own ground,
 * with no box. In a wide place it is as tall as the place and the body takes the room between the
 * title and the last sentence. In a narrow one it is one column with its own height.
 */

/** The sizes of the words: a sentence, a line of a list, a small label. */
export const TEXT = "text-[15px] leading-[23px] tracking-[-0.012em]";
export const LINE_TEXT = "text-[17px] leading-7 tracking-[-0.014em]";
export const PARAGRAPH = "text-[21px] leading-[30px] tracking-[-0.02em]";
export const LABEL = "text-ui font-medium text-fg-subtle";

export function EvidenceFrame({
  title,
  fact,
  footer,
  className,
  children,
  ...section
}: Omit<ComponentProps<"section">, "title"> & {
  title: ReactNode;
  /** One quiet fact at the right of the title. */
  fact?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <section className={cn("@container/evidence h-full min-w-0", className)} {...section}>
      <div className="flex flex-col gap-5 @min-[540px]/evidence:h-full @min-[540px]/evidence:min-h-[470px] @min-[540px]/evidence:[container:stage/size]">
        <div className="flex h-full min-h-0 flex-col gap-5">
          <header className="flex shrink-0 items-baseline justify-between gap-6">
            <h3 className="line-clamp-1 min-w-0 text-[21px] leading-7 font-semibold tracking-[-0.03em] text-fg [overflow-wrap:anywhere]">
              {title}
            </h3>
            {fact ? <p className="shrink-0 text-ui text-fg-subtle tabular-nums">{fact}</p> : null}
          </header>
          <div className="flex min-h-0 flex-1 flex-col">{children}</div>
          {footer ? (
            <footer
              className={cn(
                "flex shrink-0 flex-wrap items-baseline gap-x-5 gap-y-2 text-fg-muted",
                TEXT,
              )}
            >
              {footer}
            </footer>
          ) : null}
        </div>
      </div>
    </section>
  );
}

/** The main number, its unit smaller beside it, and a note of two lines. */
export function Hero({
  figure,
  what,
  detail,
}: {
  /** A formatted value: "3.8 s", "$3.20". */
  figure: string;
  what: ReactNode;
  detail?: ReactNode;
}) {
  const parts = figureParts(figure);
  const long = parts.reduce((sum, { value }) => sum + value.length, 0);
  return (
    <div className="flex min-w-0 items-center gap-x-4.5">
      <p
        className={cn(
          // The digits of the pixel face have an empty column at their left.
          "-ml-1 flex shrink-0 items-baseline gap-1.5 font-pixel leading-16 tracking-[-0.03em] whitespace-nowrap text-fg",
          long > 8 ? "text-[40px]" : long > 5 ? "text-[52px]" : "text-[72px]",
        )}
      >
        {parts.map(({ value, unit }) => (
          <span key={`${value} ${unit}`}>
            {value}
            {unit ? (
              <span className="ml-1.5 font-sans text-[26px] leading-none font-medium text-fg-subtle">
                {unit}
              </span>
            ) : null}
          </span>
        ))}
      </p>
      <div className="min-w-0 text-ui">
        <p className="font-medium text-fg">{what}</p>
        {detail ? <p className="text-pretty text-fg-subtle">{detail}</p> : null}
      </div>
    </div>
  );
}

/** A thin line that swells in the middle, between two parts of a body. */
export function Swell({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 100 3"
      preserveAspectRatio="none"
      className={cn("block h-[3px] w-full shrink-0 fill-fg opacity-30", className)}
    >
      <path d="M0 1.5Q50 0 100 1.5Q50 3 0 1.5Z" />
    </svg>
  );
}
