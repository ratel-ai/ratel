import Link from "next/link";
import type { ReactNode } from "react";

/**
 * A crumb whose address is data (the eval above a run, the run above a trial): the page draws it
 * in its own small Suspense as the crumb's label, plain text while it waits, then this link with
 * the look of `PageHeader`'s linked crumbs.
 */
export function CrumbLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="rounded-md outline-none hover:text-fg-muted focus-visible:ring-2 focus-visible:ring-focus"
    >
      {children}
    </Link>
  );
}
