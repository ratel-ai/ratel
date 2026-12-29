"use client";

import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Kbd } from "@ratel/design-system/kbd";
import { MessageSquare } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { useModKey } from "./AgentComposer";

/**
 * The row over a pile of cards: what they are ("3 cards for you", "Getting started"), quiet notes
 * after it, and at the right what a person can do with the pile. It knows nothing about cards.
 */
export function PileHeader({
  title,
  notes,
  live = true,
  heading,
  children,
}: {
  title: ReactNode;
  /** After the title, such as "6 done this week" or the segments of a progress. */
  notes?: ReactNode;
  /** Something waits: the coral dot before the title. */
  live?: boolean;
  /** For the title's element: its id, where the focus goes when the pile is empty. */
  heading?: ComponentProps<"h2">;
  /** At the right: `AskAgentButton`, then the pile's arrows. */
  children?: ReactNode;
}) {
  return (
    <header className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1 max-sm:gap-x-3">
      <h2
        {...heading}
        className={cn(
          "flex items-center gap-2.5 rounded-sm text-sm font-semibold text-fg outline-none focus-visible:ring-2 focus-visible:ring-focus",
          heading?.className,
        )}
      >
        {live ? <span aria-hidden className="size-1.5 rounded-full bg-accent-mark" /> : null}
        {title}
      </h2>
      {notes ? (
        <div className="flex items-center gap-4 text-ui text-fg-subtle tabular-nums">{notes}</div>
      ) : null}
      {children ? <div className="ml-auto flex items-center gap-3">{children}</div> : null}
    </header>
  );
}

/** "Ask the agent", with its shortcut: opens the floating agent, as Cmd+E does. */
export function AskAgentButton({ onClick }: { onClick: () => void }) {
  const modKey = useModKey();
  return (
    <Button
      variant="ghost"
      size="sm"
      className="gap-2 rounded-full font-normal text-fg-muted"
      onClick={onClick}
    >
      <MessageSquare aria-hidden strokeWidth={1.5} />
      <span className="max-sm:sr-only">Ask the agent</span>
      <Kbd className={cn("max-sm:hidden", !modKey && "invisible")}>{modKey ?? "⌘"}E</Kbd>
    </Button>
  );
}
