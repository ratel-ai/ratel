"use client";

import { IconButton } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Kbd } from "@ratel/design-system/kbd";
import { Spinner } from "@ratel/design-system/spinner";
import {
  Activity,
  ArrowUp,
  CalendarClock,
  Inbox,
  type LucideIcon,
  MessageCircleQuestion,
  MousePointerClick,
  Wrench,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { PageExample } from "@/lib/views/agent-chat/examples";
import { sendTarget } from "@/lib/views/agent-chat/keys";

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
 * The one input to the project agent (plan decision one-composer-no-model), on the Overview, in
 * the floating agent and on the Agent page: a text box and a send button. Shift+Enter breaks the
 * line. With `onSendHere`, Enter, the send button and a suggested prompt run it (work with me
 * here), and Cmd+Enter (Ctrl+Enter outside macOS) runs `onSend` (ask in the background); a small
 * hint names both keys (`sendTarget`). Without it, every send runs `onSend`. On an empty thread it offers the suggested prompts. There
 * is no model or effort picker: the platform picks the model. `compact` is the floating agent's.
 *
 * A send returns whether the message went out; the draft clears only then, so a failed send keeps
 * what the member typed.
 */
export function AgentComposer({
  onSend,
  onSendHere,
  hint,
  size = "full",
  inset = false,
  autoFocus = false,
  sending = false,
  working = false,
  empty,
  examples,
  error,
  placeholder,
  className,
}: {
  onSend: (text: string) => Promise<boolean>;
  /** Enter, the button and the prompts; Cmd+Enter then runs `onSend`. Absent, all run `onSend`. */
  onSendHere?: (text: string) => Promise<boolean>;
  /** What the two keys do, shown under the box when `onSendHere` is set. */
  hint?: { send: string; here: string };
  size?: "full" | "compact";
  /** The field sits in a card: the page's color, a shade off the card's. */
  inset?: boolean;
  autoFocus?: boolean;
  /** A send is in flight: the button spins and a second send waits. */
  sending?: boolean;
  /** The agent works on this thread: a message steers the run in progress. */
  working?: boolean;
  /** The thread has no message yet: the suggested prompts show. */
  empty: boolean;
  /** Short examples for the page in view (`pageExamples`); a click sends one as Enter does. */
  examples?: readonly PageExample[];
  error?: string | null;
  placeholder?: string;
  className?: string;
}) {
  const [draft, setDraft] = useState("");
  const mac = useIsMac();

  const send = async (text: string, modifier = false) => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    const target = sendTarget({ modifier, hasHere: Boolean(onSendHere) });
    const run = target === "here" && onSendHere ? onSendHere : onSend;
    if (await run(trimmed)) setDraft("");
  };
  const compact = size === "compact";

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <form
        className={cn(
          "flex flex-col rounded-lg border border-line-strong focus-within:border-line-active",
          inset ? "bg-app" : "bg-raised",
          compact ? "gap-1 px-2.5 pt-2 pb-1.5" : "gap-2 px-3 pt-3 pb-2",
        )}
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
              void send(draft, event.metaKey || event.ctrlKey);
            }
          }}
          // biome-ignore lint/a11y/noAutofocus: the floating agent opens on the member's own key press.
          autoFocus={autoFocus}
          rows={compact ? 1 : 2}
          placeholder={
            placeholder ?? (working ? "Add to the work in progress…" : "Ask the agent anything…")
          }
          aria-label="Message the agent"
          className={cn(
            "w-full resize-none bg-transparent text-ui text-fg outline-none placeholder:text-fg-subtle focus-visible:outline-none",
            compact ? "min-h-6" : "min-h-12",
          )}
        />
        <div className="flex items-center justify-end gap-3">
          {onSendHere && hint ? (
            <p className="mr-auto flex items-center gap-3 text-xs text-fg-subtle">
              <span>
                <Kbd>↵</Kbd> {hint.here}
              </span>
              <span>
                <Kbd>{mac ? "⌘" : "Ctrl+"}↵</Kbd> {hint.send}
              </span>
            </p>
          ) : null}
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
        <ul className="flex flex-wrap gap-2" aria-label="Suggested prompts">
          {AGENT_SUGGESTED_PROMPTS.map(({ title, prompt, icon: Icon }) => (
            <li key={title}>
              <button
                type="button"
                disabled={sending}
                title={prompt}
                onClick={() => void send(prompt)}
                className="inline-flex items-center gap-1.5 rounded-full border border-line bg-app px-3 py-1 text-xs text-fg-muted outline-none transition-colors hover:border-line-active hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50 motion-reduce:transition-none"
              >
                <Icon className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                {title}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {examples && examples.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label="Examples for this page">
          {examples.map((example) => {
            const Icon = example.acts ? MousePointerClick : MessageCircleQuestion;
            return (
              <li key={example.label}>
                <button
                  type="button"
                  disabled={sending}
                  title={
                    example.acts
                      ? `${example.prompt} The agent does it on this page.`
                      : example.prompt
                  }
                  onClick={() => void send(example.prompt)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-line bg-app px-2.5 py-1 text-xs text-fg-muted outline-none transition-colors hover:border-line-active hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50 motion-reduce:transition-none"
                >
                  <Icon
                    aria-hidden
                    className={cn(
                      "size-3.5 shrink-0",
                      example.acts ? "text-accent-mark" : "text-fg-subtle",
                    )}
                  />
                  {example.label}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {error ? <p className="text-ui text-danger">{error}</p> : null}
    </div>
  );
}

/** Whether the browser runs on macOS, read after mount so the server render matches. */
export function useIsMac(): boolean {
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform)), []);
  return mac;
}
