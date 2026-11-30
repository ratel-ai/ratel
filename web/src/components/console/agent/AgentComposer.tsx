"use client";

import { IconButton } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Spinner } from "@ratel/design-system/spinner";
import { Activity, ArrowUp, CalendarClock, Inbox, type LucideIcon, Wrench } from "lucide-react";
import { useState } from "react";

/** A prompt the composer offers on an empty thread: a short title and the question it sends. */
export type SuggestedPrompt = { title: string; prompt: string; icon: LucideIcon };

/** The prompts an empty thread starts from. A click sends the prompt as it is. */
export const AGENT_SUGGESTED_PROMPTS: readonly SuggestedPrompt[] = [
  { title: "Review recent changes", prompt: "What changed in the last 24 hours?", icon: Activity },
  { title: "Find failing tools", prompt: "Which tools fail most?", icon: Wrench },
  { title: "Summarize open cards", prompt: "What needs me?", icon: Inbox },
  {
    title: "Create a routine",
    prompt: "Every Monday, check the error rate",
    icon: CalendarClock,
  },
];

/**
 * The one input to the project agent, on the Overview and on the Agent page: a text box and a send
 * button, Enter sends and Shift+Enter breaks the line. On an empty thread it offers the suggested
 * prompts below the box. There is no model or effort picker: the platform picks the model.
 *
 * `onSend` returns whether the message went out; the draft clears only then, so a failed send
 * keeps what the member typed.
 */
export function AgentComposer({
  onSend,
  sending = false,
  working = false,
  empty,
  error,
  placeholder,
  className,
}: {
  onSend: (text: string) => Promise<boolean>;
  /** A send is in flight: the button spins and a second send waits. */
  sending?: boolean;
  /** The agent works on this thread: a message steers the run in progress. */
  working?: boolean;
  /** The thread has no message yet: the suggested prompts show. */
  empty: boolean;
  error?: string | null;
  placeholder?: string;
  className?: string;
}) {
  const [draft, setDraft] = useState("");

  const send = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    if (await onSend(trimmed)) setDraft("");
  };

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <form
        className="flex flex-col gap-2 rounded-lg border border-line-strong bg-raised px-3 pt-3 pb-2 focus-within:border-line-active"
        onSubmit={(event) => {
          event.preventDefault();
          void send(draft);
        }}
      >
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send(draft);
            }
          }}
          rows={2}
          placeholder={
            placeholder ?? (working ? "Add to the work in progress…" : "Ask the agent anything…")
          }
          aria-label="Message the agent"
          className="min-h-12 w-full resize-none bg-transparent text-ui text-fg outline-none placeholder:text-fg-subtle"
        />
        <div className="flex items-center justify-end">
          <IconButton
            type="submit"
            label="Send"
            variant="primary"
            size="icon-sm"
            className="rounded-full"
            disabled={!draft.trim() || sending}
            icon={sending ? <Spinner /> : <ArrowUp aria-hidden />}
          />
        </div>
      </form>
      {empty ? (
        <ul
          className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4"
          aria-label="Suggested prompts"
        >
          {AGENT_SUGGESTED_PROMPTS.map(({ title, prompt, icon: Icon }) => (
            <li key={title}>
              <button
                type="button"
                disabled={sending}
                onClick={() => void send(prompt)}
                className="flex h-full w-full items-start gap-2 rounded-md border border-line bg-raised px-3 py-2 text-left outline-none hover:border-line-active hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
              >
                <Icon className="mt-0.5 size-4 shrink-0 text-fg-subtle" aria-hidden />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-ui font-medium text-fg">{title}</span>
                  <span className="truncate text-xs text-fg-subtle">{prompt}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <p className="text-ui text-danger">{error}</p> : null}
    </div>
  );
}
