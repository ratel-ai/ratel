"use client";

import { IconButton } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Check, Eye, X } from "lucide-react";
import Link from "next/link";
import { useEffect } from "react";
import type { DoneNote } from "@/lib/views/home/done-note";
import { entityRows, lightUp } from "./page-effects";

/** How long the line stays before it goes by itself. */
const DONE_MS = 9_000;

/**
 * What the member's last Accept or Ok came to, over the cards: a check and the
 * words ("Applied", "Alert created"), the card's title, and Show, which lights up what it touched
 * on the page, or its thread when the page does not show it. It goes after a few seconds.
 */
export function AgentDoneLine({
  note,
  onClose,
  inline = false,
}: {
  note: DoneNote;
  onClose(): void;
  /** In the header line of the deck, with no ground of its own. */
  inline?: boolean;
}) {
  useEffect(() => {
    const timer = window.setTimeout(onClose, DONE_MS);
    return () => window.clearTimeout(timer);
  }, [onClose]);
  const shown = note.effects.some((effect) => entityRows(effect.entity).length > 0);
  return (
    <p
      role="status"
      className={cn(
        "done-line-in flex min-w-0 items-center gap-2.5 text-ui",
        !inline && "rounded-xl bg-success-subtle py-1.5 pr-1.5 pl-3",
      )}
      data-agent-done={note.kind}
    >
      <span
        aria-hidden
        className="flex size-4 shrink-0 items-center justify-center rounded-full bg-success text-paper"
      >
        {note.kind === "read" ? (
          <Eye className="size-2.5" />
        ) : note.kind === "applying" ? (
          <span className="size-2 animate-spin rounded-full border border-paper border-t-transparent motion-reduce:animate-none" />
        ) : (
          <Check className="size-2.5" />
        )}
      </span>
      <span className="shrink-0 font-medium text-fg">{note.word}</span>
      <span className="min-w-0 truncate text-fg-muted">{note.title}</span>
      <span className="ml-auto flex shrink-0 items-center gap-0.5">
        {shown ? (
          <button
            type="button"
            className="rounded-full px-2.5 py-1 text-xs font-medium text-fg outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus"
            onClick={() => lightUp(note.effects)}
          >
            Show
          </button>
        ) : (
          <Link
            href={note.href}
            className="rounded-full px-2.5 py-1 text-xs font-medium text-fg outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus"
          >
            Open thread
          </Link>
        )}
        <IconButton
          label="Close"
          size="icon-sm"
          variant="ghost"
          className="rounded-full text-fg-muted"
          icon={<X aria-hidden />}
          onClick={onClose}
        />
      </span>
    </p>
  );
}
