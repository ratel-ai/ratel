"use client";

import { IconButton, type IconButtonProps } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";

/**
 * Lucide's archive box, drawn here so its lid moves on its own: the lid lifts while the pointer
 * or the focus is on the button, and closes when it is pressed, to show where the item goes.
 * With reduced motion the box stays still.
 */
export function ArchiveBoxIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      data-archive-icon=""
      className={cn("size-4 overflow-visible", className)}
    >
      <rect
        width="20"
        height="5"
        x="2"
        y="3"
        rx="1"
        data-archive-lid=""
        className={cn(
          "origin-bottom-left [transform-box:fill-box]",
          "transition-[translate,rotate] duration-120 ease-enter",
          "motion-safe:group-hover/archive:-translate-y-[3px] motion-safe:group-hover/archive:-rotate-12",
          "motion-safe:group-focus-visible/archive:-translate-y-[3px] motion-safe:group-focus-visible/archive:-rotate-12",
          "motion-safe:group-active/archive:translate-y-0 motion-safe:group-active/archive:rotate-0",
        )}
      />
      <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
      <path d="M10 12h4" />
    </svg>
  );
}

export type ArchiveButtonProps = Omit<IconButtonProps, "label" | "icon">;

/** Archive as an icon button: the archive box, with "Archive" as its tooltip and its name. */
export function ArchiveButton({ size = "icon-sm", className, ...props }: ArchiveButtonProps) {
  return (
    <IconButton
      label="Archive"
      icon={<ArchiveBoxIcon />}
      size={size}
      className={cn("group/archive", className)}
      {...props}
    />
  );
}
