"use client";

import { cn } from "@ratel/design-system/cn";
import { Kbd } from "@ratel/design-system/kbd";
import { usePrefersReducedMotion } from "@ratel/design-system/use-prefers-reduced-motion";
import { type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import type { EdgeLook, HideHint } from "@/lib/views/agent-widget/edge";
import { WORK_TARGET } from "./AgentCardMinimize";

/** A new card that lands while the widget is tucked away: the edge rises once and settles. */
const RISE: Keyframe[] = [
  { translate: "0 0" },
  { translate: "0 -6px", offset: 0.35 },
  { translate: "0 0" },
];
const RISE_MS = 620;

/**
 * What stays of the floating agent after Hide: a thin line at the bottom middle of the page. The
 * edge is one real button that never moves (232 × 28 px); only what it draws does. On hover or
 * keyboard focus the line rises 3 px and a bubble names the key that opens the agent. While cards
 * wait the line is the accent and shows their count (`edgeLook`). A click shows the pill only. The
 * first hide shows `hint` over the line. Tucked away, it is where the work and the toasts land.
 */
export function AgentEdge({
  ref,
  shown,
  look,
  hint,
  modKey,
  rises,
  onShow,
  notes,
  noted = false,
}: {
  ref: Ref<HTMLButtonElement>;
  /** The widget is tucked away and the page shows it: the edge is there. */
  shown: boolean;
  look: EdgeLook;
  /** The first hide's words, while they show. */
  hint: HideHint | null;
  /** "⌘" or "Ctrl+"; null until the page knows the platform. */
  modKey: string | null;
  /** Grows by one for each new card that lands while tucked away: the edge rises once. */
  rises: number;
  onShow: () => void;
  /** What the edge says over it for a while: the card toast, a context hint (`AgentEdgeNotes`). */
  notes?: ReactNode;
  /** A note shows now: it says more than the bubble, so the bubble waits. */
  noted?: boolean;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const peek = shown && (hovered || focused);
  const accent = look.tone === "accent";

  const lift = useRef<HTMLSpanElement>(null);
  const risen = useRef(rises);
  useEffect(() => {
    if (rises === risen.current) return;
    risen.current = rises;
    if (reducedMotion || !shown) return;
    lift.current?.animate(RISE, { duration: RISE_MS, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
  }, [rises, reducedMotion, shown]);

  return (
    <div
      className={cn(
        // Under the middle of the page, beside the rail, as the widget is.
        "pointer-events-none fixed inset-x-0 bottom-0 z-panel flex justify-center md:left-60 md:[[data-rail=collapsed]_&]:left-12",
        "transition-[left] duration-200 ease-enter motion-reduce:transition-none",
      )}
    >
      {notes}
      <button
        ref={ref}
        type="button"
        aria-label={look.label}
        onClick={onShow}
        onPointerEnter={(event) => event.pointerType === "mouse" && setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onFocus={(event) => setFocused(event.currentTarget.matches(":focus-visible"))}
        onBlur={() => setFocused(false)}
        // Tucked away, the work of a reply and the toasts land on the edge.
        {...(shown ? { [WORK_TARGET]: "" } : {})}
        data-agent-edge={look.tone}
        data-peek={peek || undefined}
        className={cn(
          "group pointer-events-auto relative h-7 w-58 outline-none",
          // Out of reach while the widget shows: no pointer, no focus, nothing read aloud.
          shown ? "visible" : "invisible",
        )}
      >
        {/* The line and its count rise together when a new card lands. */}
        <span ref={lift} aria-hidden className="absolute inset-0">
          <span
            className={cn(
              // The line: a pill sunk under the window's edge, 4 px of it in view.
              "absolute -bottom-4 left-1/2 -ml-22 block h-5 w-44 rounded-xl border-[1.5px] bg-hover",
              "transition-[translate,border-color] duration-240 ease-enter motion-reduce:transition-none",
              accent ? "border-accent-mark" : "border-fg/40",
              // It comes up after the pill went down, and goes down at once.
              shown ? "translate-y-0 delay-140" : "translate-y-5",
              peek && "-translate-y-[3px] delay-0",
              peek && !accent && "border-fg/60",
              "group-focus-visible:border-focus",
            )}
          />
          {look.count ? (
            <span
              className={cn(
                // The waiting cards, on the line; the bubble says them on hover.
                "absolute bottom-1.5 left-1/2 flex h-5 min-w-5 -translate-x-1/2 items-center justify-center rounded-full bg-accent-mark px-1.5 text-xs font-medium text-on-accent-mark tabular-nums",
                "transition-[translate,opacity] duration-240 ease-enter motion-reduce:transition-none",
                shown && !peek && !hint ? "opacity-100" : "translate-y-1 opacity-0",
              )}
            >
              {look.count}
            </span>
          ) : null}
        </span>
        <span
          aria-hidden
          className={cn(
            // The key that opens the agent, while the pointer or the focus is on the edge.
            "absolute bottom-[11px] left-1/2 flex h-[26px] origin-bottom -translate-x-1/2 items-center gap-1.5 rounded-full border border-line-strong bg-overlay px-2.5 text-xs whitespace-nowrap text-fg shadow-overlay",
            "transition-[opacity,translate,scale] duration-220 ease-enter motion-reduce:transition-none",
            peek && !hint && !noted && modKey
              ? "translate-y-0 scale-100 opacity-100"
              : "pointer-events-none translate-y-1.5 scale-90 opacity-0",
          )}
        >
          {look.say ? <span>{look.say}</span> : null}
          <kbd className="font-sans tracking-wider text-fg-muted group-data-peek:text-fg">
            {modKey}E
          </kbd>
        </span>
        <span
          aria-hidden
          className={cn(
            // The first hide: how to show the agent again.
            "absolute bottom-[13px] left-1/2 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full border border-line-strong bg-overlay px-3 text-sm whitespace-nowrap text-fg shadow-overlay",
            "transition-[opacity,translate] duration-260 ease-enter motion-reduce:transition-none",
            hint && shown
              ? "translate-y-0 opacity-100 delay-240"
              : "pointer-events-none translate-y-1.5 opacity-0",
          )}
        >
          {hint ? (
            <>
              {hint.before}
              {hint.key ? (
                <Kbd className="rounded-full border-transparent bg-fg/[0.09] px-2 tracking-wide">
                  {hint.key}
                </Kbd>
              ) : null}
              {hint.after}
            </>
          ) : null}
        </span>
      </button>
    </div>
  );
}
