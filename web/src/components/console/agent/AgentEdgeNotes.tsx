"use client";

import { BadgerMark } from "@ratel/design-system/badger-mark";
import { cn } from "@ratel/design-system/cn";
import { Kbd } from "@ratel/design-system/kbd";
import type { Paper } from "@ratel/design-system/paper";
import { X } from "lucide-react";
import type { Ref } from "react";
import { PaperDot } from "./AgentCardTopic";

/**
 * The notes over the edge of the tucked-away floating agent (`notes.ts` decides when): the card
 * toast and a context hint. Each stays drawn, so it can rise in and sink out; `data-on` says it
 * shows (the toast dock stands over what shows, `toast-dock.tsx`). Both rise out of the edge.
 */

const NOTE =
  "pointer-events-none invisible absolute left-1/2 max-w-[calc(100vw-1.5rem)] origin-bottom -translate-x-1/2 translate-y-3.5 scale-96 opacity-0 [transition:opacity_160ms_ease-out,translate_280ms_var(--ease-enter),scale_280ms_var(--ease-enter),visibility_0s_280ms] motion-reduce:transition-none";
const NOTE_ON =
  "data-on:pointer-events-auto data-on:visible data-on:translate-y-0 data-on:scale-100 data-on:opacity-100 data-on:[transition:opacity_160ms_ease-out,translate_300ms_var(--ease-enter),scale_300ms_var(--ease-enter),visibility_0s]";

/**
 * A card landed while the widget is tucked away: the toast names it for a few seconds, over the
 * edge, so the edge and its count stay in view. A click (or Cmd+E) opens the box on it; the
 * pointer or the focus on it stops its time.
 */
export function CardToast({
  ref,
  card,
  paper,
  heading,
  modKey,
  onOpen,
  onHold,
  onRelease,
}: {
  ref: Ref<HTMLButtonElement>;
  /** The card's title; null when the toast does not show. */
  card: string | null;
  /** The paper of the card, for its dot; absent in the `plain` look. */
  paper?: Paper;
  /** How many cards wait: "A card waits", or "2 cards wait" (`toastHeading`). */
  heading: string;
  modKey: string | null;
  onOpen: () => void;
  onHold: () => void;
  onRelease: () => void;
}) {
  return (
    <button
      ref={ref}
      type="button"
      data-edge-note=""
      data-on={card !== null || undefined}
      // The live region of the widget says it; the toast itself is for the eye and the pointer.
      aria-hidden={card === null || undefined}
      aria-label={card ? `${heading}: ${card}. Open it.` : undefined}
      tabIndex={card === null ? -1 : 0}
      onClick={onOpen}
      onPointerEnter={onHold}
      onPointerLeave={onRelease}
      onFocus={onHold}
      onBlur={onRelease}
      className={cn(
        NOTE,
        NOTE_ON,
        "group bottom-[30px] flex h-12 w-max items-center gap-3 rounded-2xl border border-fg/15 bg-overlay pr-2 pl-4 text-left shadow-overlay outline-none focus-visible:ring-2 focus-visible:ring-focus",
      )}
    >
      <BadgerMark className="h-[13px] w-auto shrink-0 text-brand-cream" />
      <span className="flex min-w-0 flex-col">
        <span className="flex items-center gap-1.5 text-xs font-medium text-accent-mark">
          {paper ? <PaperDot paper={paper} /> : null}
          {heading}
        </span>
        <span className="truncate text-ui text-fg">{card}</span>
      </span>
      <span className="ml-1 shrink-0 rounded-[10px] bg-fg/[0.06] px-2.5 py-1.5 text-xs whitespace-nowrap text-fg-muted transition-colors duration-120 group-hover:bg-fg/[0.11] group-hover:text-fg">
        <kbd className="font-sans tracking-wide text-fg">{modKey ?? "⌘"}E</kbd> to open
      </span>
    </button>
  );
}

/**
 * A one-time hint of the page in view: how Cmd+E helps here. It goes with its x, on Cmd+E, or
 * after a few seconds.
 */
export function ContextHint({
  words,
  onDismiss,
}: {
  /** The hint's words around its key; null when no hint shows. */
  words: { before: string; key: string; after: string } | null;
  onDismiss: () => void;
}) {
  return (
    <div
      role="note"
      data-edge-note=""
      data-on={words !== null || undefined}
      aria-hidden={words === null || undefined}
      className={cn(
        NOTE,
        NOTE_ON,
        "bottom-3.5 flex h-[34px] items-center gap-1.5 rounded-full border border-line-strong bg-overlay pr-1 pl-3.5 text-ui whitespace-nowrap text-fg shadow-overlay",
      )}
    >
      {words ? (
        <span className="truncate">
          {words.before ? `${words.before} ` : null}
          <Kbd className="mx-0.5 rounded-full border-transparent bg-fg/[0.09] px-2 tracking-wide">
            {words.key}
          </Kbd>{" "}
          {words.after}
        </span>
      ) : null}
      <button
        type="button"
        aria-label="Dismiss the hint"
        tabIndex={words === null ? -1 : 0}
        onClick={onDismiss}
        className="grid size-[26px] shrink-0 place-items-center rounded-full text-fg-subtle outline-none transition-colors duration-120 hover:bg-selected hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
      >
        <X aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}
