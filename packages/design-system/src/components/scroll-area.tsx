"use client";

import { ScrollArea as BaseScrollArea } from "@base-ui/react/scroll-area";
import type { ReactNode } from "react";
import { cn } from "../cn";

const FADE = {
  horizontal: "scroll-fade-x",
  vertical: "scroll-fade-y",
} as const;

/**
 * A region that scrolls on one axis, with no native scrollbar: the edge fades (`scroll-fade-x` or
 * `scroll-fade-y`) show there is more, and a thin bar shows while the pointer is over it. For a
 * row that must stay on one line (segmented options, chips), use `orientation="horizontal"`.
 */
export function ScrollArea({
  orientation = "vertical",
  fade = true,
  className,
  viewportClassName,
  children,
}: {
  orientation?: "horizontal" | "vertical";
  /** Fades the edges while there is more to scroll past them. */
  fade?: boolean;
  className?: string;
  viewportClassName?: string;
  children: ReactNode;
}) {
  const horizontal = orientation === "horizontal";
  return (
    <BaseScrollArea.Root className={cn("relative min-w-0", className)}>
      <BaseScrollArea.Viewport
        className={cn(
          "outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset",
          horizontal ? "w-full overflow-x-auto" : "h-full overflow-y-auto",
          fade && FADE[orientation],
          viewportClassName,
        )}
      >
        <BaseScrollArea.Content className={horizontal ? "w-max" : undefined}>
          {children}
        </BaseScrollArea.Content>
      </BaseScrollArea.Viewport>
      <BaseScrollArea.Scrollbar
        orientation={orientation}
        className={cn(
          "flex opacity-0 transition-opacity duration-120 data-hovering:opacity-100 data-scrolling:opacity-100",
          horizontal ? "h-1 px-0.5" : "w-1 py-0.5",
        )}
      >
        <BaseScrollArea.Thumb className="rounded-full bg-line-strong" />
      </BaseScrollArea.Scrollbar>
    </BaseScrollArea.Root>
  );
}
