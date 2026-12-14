"use client";

import { BadgerMark } from "@ratel/design-system/badger-mark";
import { cn } from "@ratel/design-system/cn";
import { useLayoutEffect, useRef } from "react";

/**
 * The project agent in the onboarding flow. On the first step it introduces itself: its avatar,
 * large, and what it does. On every later step it stays at the top of the card, small, with one
 * short line for the step. Its avatar moves from where it was to its new place (also across the
 * page's mounts, from the last place kept here): a FLIP of transform only, so nothing else moves.
 * With reduced motion it does not move: it is in its place at once.
 */

/** Where the avatar was last drawn, across mounts of the page. One flow is open at a time. */
let lastAvatar: DOMRect | null = null;

const MOVE_MS = 420;

export function AgentGuide({
  step,
  intro,
  text,
}: {
  /** The step shown: the avatar moves when it changes. */
  step: string;
  /** The first step: the agent introduces itself. */
  intro: boolean;
  /** What the agent says over this step. */
  text: string;
}) {
  const avatar = useRef<HTMLSpanElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the avatar moves on a new step or a new size.
  useLayoutEffect(() => {
    const element = avatar.current;
    if (!element) return;
    const before = lastAvatar;
    const now = element.getBoundingClientRect();
    if (before && !reducedMotion() && moved(before, now)) {
      element.style.transition = "none";
      element.style.transformOrigin = "top left";
      element.style.transform = `translate(${before.left - now.left}px, ${before.top - now.top}px) scale(${before.width / now.width})`;
      // Lay out the start, so the change to no transform is a transition.
      void element.offsetWidth;
      element.style.transition = `transform ${MOVE_MS}ms var(--ease-enter)`;
      element.style.transform = "";
    }
    return () => {
      lastAvatar = element.getBoundingClientRect();
    };
  }, [step, intro]);

  return (
    <aside
      aria-label="Your project agent"
      className={cn("flex gap-3", intro ? "flex-col items-start" : "items-center")}
    >
      <span
        ref={avatar}
        aria-hidden
        className={cn(
          "flex shrink-0 items-center justify-center rounded-full bg-brand-green ring-1 ring-line/60",
          intro ? "size-14" : "size-8",
        )}
      >
        <BadgerMark className={cn("w-auto text-brand-cream", intro ? "h-5" : "h-3")} />
      </span>
      {intro ? (
        <div className="flex flex-col gap-1">
          <p className="text-ui font-medium text-fg">Hi, I’m your project agent.</p>
          <p className="text-pretty text-sm text-fg-subtle">{text}</p>
        </div>
      ) : (
        <p key={step} className="onboarding-guide-line text-pretty text-xs text-fg-subtle">
          {text}
        </p>
      )}
    </aside>
  );
}

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function moved(before: DOMRect, now: DOMRect): boolean {
  return (
    Math.abs(before.left - now.left) > 0.5 ||
    Math.abs(before.top - now.top) > 0.5 ||
    Math.abs(before.width - now.width) > 0.5
  );
}
