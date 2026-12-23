"use client";

import { cn } from "@ratel/design-system/cn";
import { usePeek } from "@ratel/design-system/panel";
import Link from "next/link";
import type { ReactNode } from "react";

/** A link from Task details to an issue of the page under it: the issue's panel takes this one's place, with no reload. */
export function IssueLink({
  id,
  href,
  className,
  children,
}: {
  id: string;
  href: string;
  className?: string;
  children: ReactNode;
}) {
  const peek = usePeek();
  return (
    <Link
      href={href}
      scroll={false}
      prefetch={false}
      className={cn(
        "rounded-sm text-ui font-medium text-fg outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus",
        className,
      )}
      data-root-cause-issue={id}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        peek.open(id);
      }}
    >
      {children}
    </Link>
  );
}
