import Link from "next/link";
import type { ReactNode } from "react";

const BACK_LINK =
  "inline-flex w-fit items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.1em] text-warm-muted";

/** Back to the list a detail page came from. Without `href` (a skeleton's) it reads as plain text. */
export function BackLink({ href, children }: { href?: string; children: ReactNode }) {
  if (!href)
    return (
      <span className={BACK_LINK}>
        <span aria-hidden>←</span>
        {children}
      </span>
    );
  return (
    <Link href={href} className={`${BACK_LINK} transition-colors hover:text-cream`}>
      <span aria-hidden>←</span>
      {children}
    </Link>
  );
}
