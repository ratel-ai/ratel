"use client";

import { DotLoader } from "@ratel/design-system/dot-matrix";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** How often the page is read again while something runs. */
const REFRESH_MS = 5_000;

export type BackgroundWork = {
  /** The step the work belongs to. */
  step: string;
  /** What runs, in a few words ("Finding your agents"). */
  label: string;
  /** The step's page. */
  href: string;
};

/**
 * The work that goes on while the person moves through the flow, in one small pill at the bottom
 * of the page, as the floating agent's. It links to the step the work belongs to, and goes away
 * once the page reads the work done.
 */
export function BackgroundPill({ work, current }: { work: BackgroundWork[]; current: string }) {
  const router = useRouter();
  const running = work.length > 0;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [running, router]);

  const [first, ...rest] = work;
  if (!first) return null;
  const content = (
    <>
      <DotLoader size="sm" />
      <span className="min-w-0 truncate">{first.label}</span>
      {rest.length > 0 ? (
        <span className="shrink-0 text-fg-subtle tabular-nums">+{rest.length}</span>
      ) : null}
    </>
  );
  const pill =
    "pill-in surface-glass pointer-events-auto flex h-10 max-w-[min(22rem,100%)] items-center gap-2.5 rounded-full px-4 text-sm text-fg";
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 bottom-6 z-20 flex justify-center px-4"
    >
      {first.step === current ? (
        <div className={pill}>{content}</div>
      ) : (
        <Link
          href={first.href}
          className={`${pill} outline-none transition-[translate] duration-150 ease-out hover:-translate-y-px focus-visible:ring-2 focus-visible:ring-focus motion-reduce:transition-none`}
        >
          {content}
        </Link>
      )}
    </div>
  );
}
