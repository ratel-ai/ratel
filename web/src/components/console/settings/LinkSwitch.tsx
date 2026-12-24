import { cn } from "@ratel/design-system/cn";
import { LinkPending } from "@ratel/design-system/link-pending";
import { SELECTION_SCOPE, selectionLink } from "@ratel/design-system/link-selection";
import type { PendingReach } from "@ratel/design-system/pending-reach";
import Link from "next/link";
import type { ReactNode } from "react";

export type LinkSwitchOption = { href: string; label: ReactNode; active: boolean };

/**
 * A segmented switch whose options are links, so the choice lives in the URL
 * and survives a reload (DESIGN.md, Everything is a URL). Same look as the
 * ds SegmentedControl. The option clicked takes the selection at once, and what it reloads dims
 * while it loads: by default the page's body, for a switch in the page's header.
 */
export function LinkSwitch({
  options,
  label,
  className,
  reach = "body",
}: {
  options: readonly LinkSwitchOption[];
  label: string;
  className?: string;
  reach?: PendingReach;
}) {
  return (
    <nav
      aria-label={label}
      className={cn(
        "inline-flex items-center gap-0.5 rounded-md border border-line bg-app p-0.5",
        SELECTION_SCOPE,
        className,
      )}
    >
      {options.map((option) => (
        <Link
          key={option.href}
          href={option.href}
          scroll={false}
          aria-current={option.active ? "true" : undefined}
          className={cn(
            "inline-flex h-6 items-center gap-1.5 rounded-[4px] px-2 text-ui font-medium whitespace-nowrap outline-none transition-colors duration-120 focus-visible:ring-2 focus-visible:ring-focus",
            option.active ? "bg-segment text-fg shadow-control" : "text-fg-muted hover:text-fg",
            selectionLink(option.active),
          )}
        >
          {option.label}
          <LinkPending reach={reach} />
        </Link>
      ))}
    </nav>
  );
}
