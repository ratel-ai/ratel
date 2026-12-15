"use client";

import { DotLoader } from "@ratel/design-system/dot-matrix";
import { CircleCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** How long the success shows before the flow moves on: long enough to read, short enough to wait. */
const SHOW_MS = 1_200;

/**
 * Back from a connection made on another site (GitHub, Slack) with nothing left to choose: the
 * step says it worked, then the flow moves on to its next step by itself.
 */
export function SuccessThenNext({ message, nextHref }: { message: string; nextHref: string }) {
  const router = useRouter();
  useEffect(() => {
    const timer = setTimeout(() => router.replace(nextHref), SHOW_MS);
    return () => clearTimeout(timer);
  }, [nextHref, router]);
  return (
    <p
      role="status"
      // The step is settled: its Skip for now goes (step-transitions.css).
      data-step-settled
      className="onboarding-success flex items-center gap-2.5 py-1 text-ui text-fg"
    >
      <CircleCheck
        aria-hidden
        strokeWidth={1.75}
        className="onboarding-success-mark size-5 text-success"
      />
      {message}
    </p>
  );
}

/** While the connection finishes in place (a repository being linked). */
export function Finishing({ message }: { message: string }) {
  return (
    <p role="status" className="flex items-center gap-2.5 py-1 text-ui text-fg-muted">
      <DotLoader size="sm" />
      {message}
    </p>
  );
}
