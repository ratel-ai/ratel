"use client";

import { IconButton } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Kbd } from "@ratel/design-system/kbd";
import type { Paper } from "@ratel/design-system/paper";
import { Spinner } from "@ratel/design-system/spinner";
import { Activity, ArrowUp, CalendarClock, Inbox, type LucideIcon, Wrench, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { PageExample } from "@/lib/views/agent-chat/examples";
import { sendTarget } from "@/lib/views/agent-chat/keys";
import type { CardTopic } from "@/lib/views/home/card-topic";
import { TopicTag } from "./AgentCardTopic";

/** The card the text box answers: its topic's tag and its title, shown above the text. */
export type ReplyLink = { topic: CardTopic; paper?: Paper; title: string };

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
 * With `replyTo`, the text box answers a card: one line above the text names the card, every send
 * runs `onReply` (a reply always works in the background), the key hints say so, and Escape or the
 * line's x removes the link and keeps the text (`onClearReply`). The examples wait meanwhile.
 *
 * A send returns whether the message went out; the draft clears only then, so a failed send keeps
 * what the member typed.
 */
export function AgentComposer({
  onSend,
  onSendHere,
  hint,
  replyTo,
  onReply,
  onClearReply,
  replyLabel = "Replying to",
  replyHint = "reply, the agent works in the background",
  replyEscHint = "stop replying",
  tint,
  size = "full",
  inset = false,
  autoFocus = false,
  initialDraft = "",
  sending = false,
  working = false,
  empty,
  examples,
  floating = false,
  error,
  placeholder,
  className,
}: {
  onSend: (text: string) => Promise<boolean>;
  /** Enter, the button and the prompts; Cmd+Enter then runs `onSend`. Absent, all run `onSend`. */
  onSendHere?: (text: string) => Promise<boolean>;
  /** What the two keys do, shown under the box when `onSendHere` is set. */
  hint?: { send: string; here: string };
  /** The card the text box answers now. */
  replyTo?: ReplyLink | null;
  /** Every send while `replyTo` is set. */
  onReply?: (text: string) => Promise<boolean>;
  /** Remove the link; the text stays. */
  onClearReply?: () => void;
  /** The words before the linked card's title. */
  replyLabel?: string;
  /** What Enter does while a card is linked. */
  replyHint?: string;
  /** What Escape does while a card is linked. */
  replyEscHint?: string;
  /** A topic tint class (`TOPIC_TINT`): the box takes the linked card's color. */
  tint?: string;
  size?: "full" | "compact";
  /** The field sits in a card: the page's color, a shade off the card's. */
  inset?: boolean;
  autoFocus?: boolean;
  /**
   * The text the box opens with, not sent: the member edits it or sends it. Read when the box
   * mounts; the caret goes after it.
   */
  initialDraft?: string;
  /** A send is in flight: the button spins and a second send waits. */
  sending?: boolean;
  /** The agent works on this thread: a message steers the run in progress. */
  working?: boolean;
  /** The thread has no message yet: the suggested prompts show. */
  empty: boolean;
  /** Short examples for the page in view (`pageExamples`); a click sends one as Enter does. */
  examples?: readonly PageExample[];
  /**
   * Over the page with nothing under it (the floating agent): each example is a chip of glass of
   * its own under the box, instead of a frame around the box and its examples.
   */
  floating?: boolean;
  error?: string | null;
  placeholder?: string;
  className?: string;
}) {
  const [draft, setDraft] = useState(initialDraft);
  const [focused, setFocused] = useState(false);
  const modKey = useModKey();

  const send = async (text: string, modifier = false) => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    const target = sendTarget({ modifier, hasHere: Boolean(onSendHere) });
    const run = linked ? linked.send : target === "here" && onSendHere ? onSendHere : onSend;
    if (await run(trimmed)) setDraft("");
  };
  const compact = size === "compact";
  // The link holds only with a way to send the reply.
  const linked = replyTo && onReply ? { ...replyTo, send: onReply } : null;

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <form
        className={cn(
          "agent-composer flex flex-col",
          linked && tint,
          // The send button sits as far from the right edge as from the bottom.
          compact ? "gap-1 pt-2.5 pr-2.5 pb-2.5 pl-3" : "gap-2 pt-3.5 pr-2.5 pb-2.5 pl-4",
        )}
        data-compact={compact ? "" : undefined}
        data-inset={inset ? "" : undefined}
        onSubmit={(event) => {
          event.preventDefault();
          void send(draft);
        }}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
        }}
      >
        {linked ? (
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted" data-reply-link>
            <span className="shrink-0">{replyLabel}</span>
            <TopicTag topic={linked.topic} paper={linked.paper} />
            <span className="min-w-0 truncate font-medium text-fg" title={linked.title}>
              {linked.title}
            </span>
            <button
              type="button"
              onClick={onClearReply}
              aria-label={`Stop replying to ${linked.title}`}
              className="ml-auto inline-flex size-6 shrink-0 items-center justify-center rounded-full text-fg-subtle outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
            >
              <X aria-hidden className="size-3.5" />
            </button>
          </p>
        ) : null}
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && linked) {
              // Only the link goes: the text stays, and what is around the box stays open.
              event.preventDefault();
              event.stopPropagation();
              onClearReply?.();
              return;
            }
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send(draft, event.metaKey || event.ctrlKey);
            }
          }}
          // biome-ignore lint/a11y/noAutofocus: the floating agent opens on the member's own key press.
          autoFocus={autoFocus}
          // A text the box opens with: the caret after it, to go on writing.
          onFocus={(event) => {
            if (initialDraft && event.currentTarget.value === initialDraft) {
              const end = initialDraft.length;
              event.currentTarget.setSelectionRange(end, end);
            }
          }}
          rows={compact ? 1 : 2}
          placeholder={
            linked
              ? "Reply to the agent about this card…"
              : (placeholder ??
                (working ? "Add to the work in progress…" : "Ask the agent anything…"))
          }
          aria-label={linked ? `Reply to the agent about ${linked.title}` : "Message the agent"}
          className={cn(
            // 16px on a touch screen: iOS Safari zooms into a smaller field when it takes the focus.
            "w-full resize-none bg-transparent text-ui pointer-coarse:text-base text-fg outline-none placeholder:text-fg-subtle focus-visible:outline-none",
            compact ? "min-h-6" : "min-h-12",
          )}
        />
        <div className="flex items-center justify-end gap-3">
          {/* The keys are said while the member writes, not before. */}
          {!focused && !draft ? null : linked ? (
            <p className="mr-auto flex items-center gap-3 text-xs text-fg-subtle">
              <span>
                <Kbd>↵</Kbd> {replyHint}
              </span>
              <span>
                <Kbd>Esc</Kbd> {replyEscHint}
              </span>
            </p>
          ) : onSendHere && hint ? (
            <p className="mr-auto flex items-center gap-3 text-xs text-fg-subtle">
              <span>
                <Kbd>↵</Kbd> {hint.here}
              </span>
              <span>
                <Kbd className={modKey ? undefined : "invisible"}>{modKey ?? "⌘"}↵</Kbd> {hint.send}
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
      {empty && !linked ? (
        <ul className="flex flex-wrap gap-2" aria-label="Suggested prompts">
          {AGENT_SUGGESTED_PROMPTS.map(({ title, prompt }) => (
            <li key={title}>
              <button
                type="button"
                disabled={sending}
                title={prompt}
                onClick={() => void send(prompt)}
                className="inline-flex items-center gap-1.5 rounded-full border border-line bg-app px-3 py-1 text-xs text-fg-muted outline-none transition-colors hover:border-line-active hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50 motion-reduce:transition-none"
              >
                {title}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {examples && examples.length > 0 && !linked ? (
        // A little in from the glass's edge, as the box's text is from the box's.
        <ul
          className={cn("flex flex-wrap gap-1.5", floating ? "justify-center" : "px-1 pb-1")}
          aria-label="Examples for this page"
        >
          {examples.map((example) => (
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
                className={cn(
                  "inline-flex items-center rounded-full text-xs outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50 motion-reduce:transition-none",
                  floating
                    ? "surface-glass h-8 px-3 text-fg transition-[translate] duration-150 ease-out hover:-translate-y-px"
                    : "border border-line px-2.5 py-1 text-fg-muted transition-colors hover:border-line-active hover:bg-hover hover:text-fg",
                )}
              >
                {example.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="text-ui text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Whether the browser runs on macOS, read after mount so the server render matches. */
export function useIsMac(): boolean {
  return useModKey() === "⌘";
}

/**
 * The modifier key a shortcut hint names: "⌘" on a Mac, "Ctrl+" elsewhere, null until the page
 * knows, so the server's first draw never says Ctrl to a Mac.
 */
export function useModKey(): "⌘" | "Ctrl+" | null {
  const [key, setKey] = useState<"⌘" | "Ctrl+" | null>(null);
  useEffect(() => setKey(/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+"), []);
  return key;
}
