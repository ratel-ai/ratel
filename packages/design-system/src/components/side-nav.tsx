"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { cn } from "../cn";
import { LinkPending } from "./link-pending";
import { SELECTION_SCOPE, selectionLink } from "./link-selection";
import { isCurrentTab } from "./tab-model";

const ITEM =
  "flex h-8 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-sm whitespace-nowrap text-fg-muted outline-none transition-colors duration-120 hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-fg-subtle";
const ITEM_ACTIVE = "bg-selected font-medium text-fg hover:bg-selected [&_svg]:text-fg";

export type SideNavItem = {
  href: string;
  label: ReactNode;
  /** A 16 px lucide icon, before the label. */
  icon?: ReactNode;
  /** Match the pathname exactly (an index item), instead of as a prefix. */
  exact?: boolean;
};

/**
 * The sections of a page as a vertical list of URLs (Settings). The current one is filled. A row
 * of items below `lg`, a column from `lg`. A clicked item takes the fill while its page loads
 * (link-selection.ts); aria-current stays on the page shown until the new one lands.
 */
export function SideNav(props: {
  items: readonly SideNavItem[];
  label: string;
  className?: string;
}) {
  return <SideNavList {...props} pathname={usePathname() ?? ""} />;
}

/** `SideNav` with the pathname given, so it renders without a router. */
export function SideNavList({
  items,
  label,
  pathname,
  className,
}: {
  items: readonly SideNavItem[];
  label: string;
  pathname: string;
  className?: string;
}) {
  return (
    <nav
      aria-label={label}
      className={cn(
        SELECTION_SCOPE,
        "flex gap-1 overflow-x-auto lg:flex-col lg:overflow-visible",
        className,
      )}
    >
      {items.map((item) => {
        const active = isCurrentTab(item.href, pathname, item.exact);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(ITEM, active && ITEM_ACTIVE, selectionLink(active))}
          >
            {item.icon}
            {item.label}
            <LinkPending />
          </Link>
        );
      })}
    </nav>
  );
}
