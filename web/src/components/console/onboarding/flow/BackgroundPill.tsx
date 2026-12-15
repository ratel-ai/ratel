"use client";

import { DotLoader } from "@ratel/design-system/dot-matrix";
import { CircleCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { useFirstDataPoll } from "@/components/console/onboarding/use-first-data-poll";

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
 * The first trace, as the pill follows it: awaited while its step is to do and the person is on
 * another step, in once it arrived. `href` is the traces step.
 */
export type TraceWatch = { projectId: string; state: "awaited" | "in"; href: string };

const PILL =
  "pill-in surface-glass pointer-events-auto flex h-10 max-w-[min(22rem,100%)] items-center gap-2.5 rounded-full px-4 text-sm text-fg";
const PILL_LINK = `${PILL} outline-none transition-[translate] duration-150 ease-out hover:-translate-y-px focus-visible:ring-2 focus-visible:ring-focus motion-reduce:transition-none`;

/** What this tab keeps while the first trace is awaited, so its arrival can be told once. */
const awaitedKey = (projectId: string) => `ratel.onboarding.awaited-trace.${projectId}`;

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * The work that goes on while the person moves through the flow, in one small pill at the bottom
 * of the page, as the floating agent's. It links to the step the work belongs to, and goes away
 * once the page reads the work done.
 *
 * The first trace is such work, done by the person's own agent: while it is awaited the pill says
 * so and asks for it every few seconds; when it arrives while the person is on another step, the
 * pill says that it is in, and leads to the traces step, which shows it. Told once: the pill goes
 * when the person opens the traces step.
 */
export function BackgroundPill({
  work,
  current,
  trace = null,
}: {
  work: BackgroundWork[];
  current: string;
  trace?: TraceWatch | null;
}) {
  const router = useRouter();
  const running = work.length > 0;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [running, router]);

  const awaited = trace?.state === "awaited";
  useFirstDataPoll(trace?.projectId ?? "", awaited);
  // Whether this tab saw the trace awaited: only then is its arrival news.
  const [wasAwaited, setWasAwaited] = useState(false);
  const projectId = trace?.projectId;
  const traceState = trace?.state;
  useEffect(() => {
    if (!projectId) return;
    const key = awaitedKey(projectId);
    if (current === "traces") {
      storage()?.removeItem(key);
      setWasAwaited(false);
      return;
    }
    if (traceState === "awaited") storage()?.setItem(key, "1");
    setWasAwaited(storage()?.getItem(key) === "1");
  }, [projectId, traceState, current]);

  const arrived = trace?.state === "in" && wasAwaited && current !== "traces";
  if (arrived && trace) {
    return (
      <Shell>
        <Link href={trace.href} className={PILL_LINK}>
          <CircleCheck aria-hidden strokeWidth={1.75} className="size-4 shrink-0 text-success" />
          <span className="min-w-0 truncate">Your first trace is in</span>
          <span className="shrink-0 text-fg-subtle">See it</span>
        </Link>
      </Shell>
    );
  }

  const items: BackgroundWork[] = [
    ...work,
    ...(awaited && trace
      ? [{ step: "traces", label: "Waiting for your first trace", href: trace.href }]
      : []),
  ];
  const [first, ...rest] = items;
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
  return (
    <Shell>
      {first.step === current ? (
        <div className={PILL}>{content}</div>
      ) : (
        <Link href={first.href} className={PILL_LINK}>
          {content}
        </Link>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 bottom-6 z-20 flex justify-center px-4"
    >
      {children}
    </div>
  );
}
