"use client";

import { IconButton } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { ChevronLeft, ChevronRight } from "lucide-react";

/** Previous and Next, and where the open card is in the pile. `short`: "2/5", in a card's line. */
export function PileNav({
  at,
  count,
  onPrevious,
  onNext,
  short = false,
  size = "icon-sm",
  className,
}: {
  at: number;
  count: number;
  onPrevious: () => void;
  onNext: () => void;
  short?: boolean;
  size?: "icon" | "icon-sm";
  className?: string;
}) {
  return (
    <nav className={cn("flex items-center gap-0.5", className)} aria-label="Cards">
      <IconButton
        label="Previous card"
        size={size}
        className="rounded-full"
        icon={<ChevronLeft aria-hidden />}
        onClick={onPrevious}
      />
      <span
        className="px-0.5 text-xs whitespace-nowrap text-fg-subtle tabular-nums"
        aria-live="polite"
      >
        {short ? (
          <>
            <span className="sr-only">
              {at + 1} of {count}
            </span>
            <span aria-hidden>
              {at + 1}/{count}
            </span>
          </>
        ) : (
          `${at + 1} of ${count}`
        )}
      </span>
      <IconButton
        label="Next card"
        size={size}
        className="rounded-full"
        icon={<ChevronRight aria-hidden />}
        onClick={onNext}
      />
    </nav>
  );
}
