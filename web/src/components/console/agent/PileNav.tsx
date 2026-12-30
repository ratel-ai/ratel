"use client";

import { IconButton } from "@ratel/design-system/button";
import { ChevronLeft, ChevronRight } from "lucide-react";

/** Previous and Next, and where the open card is in the pile. */
export function PileNav({
  at,
  count,
  onPrevious,
  onNext,
  size = "icon-sm",
}: {
  at: number;
  count: number;
  onPrevious: () => void;
  onNext: () => void;
  size?: "icon" | "icon-sm";
}) {
  return (
    <nav className="flex items-center gap-0.5" aria-label="Cards">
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
        {at + 1} of {count}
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
