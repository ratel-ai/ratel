"use client";

import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { usePrefersReducedMotion } from "@ratel/design-system/use-prefers-reduced-motion";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import {
  readAgentThreadAction,
  sendAgentMessageAction,
} from "@/app/(console)/project/[projectId]/agent/actions";
import type { MessageDto } from "@/lib/agents/threads/dto";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import {
  AgentCard,
  type CardActInput,
  type CardActResult,
  type CardDismissAction,
} from "./AgentCard";
import { AgentChat } from "./AgentMessage";

/**
 * The pieces of the Overview's conversation with the project agent (`OverviewAgentPanel`): the
 * agent's own lines, written out as they arrive, and a card opened in place as the workspace of a
 * conversation, its thread under it.
 */

/** How many characters a streamed line writes per frame. */
const CHARS_PER_TICK = 3;
const TICK_MS = 14;
/** The card in work reads its thread at this rhythm while the agent works on it. */
const THREAD_POLL_MS = 1_500;

const FOCUS_NAME = "agent-focus-card";

/**
 * Whether the conversation arrives with motion: the first time this browser tab sees this set of
 * cards. Seen again (a reload, a way back to the page), it is there at once.
 */
export function useArrival(projectId: string, cards: readonly NeedsYouCard[]): boolean | null {
  const reduced = usePrefersReducedMotion();
  const [arrive, setArrive] = useState<boolean | null>(null);
  const key = cards
    .map((card) => card.id)
    .sort()
    .join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: decided once, for the first set read.
  useLayoutEffect(() => {
    if (arrive !== null) return;
    if (reduced) return setArrive(false);
    const storeKey = `ratel.agent.greeted.${projectId}`;
    let seen: string | null = null;
    try {
      seen = window.sessionStorage.getItem(storeKey);
      window.sessionStorage.setItem(storeKey, key);
    } catch {
      // Storage refused: the greeting arrives each time.
    }
    setArrive(seen !== key);
  }, [key]);
  return arrive;
}

/** The text of `full` written out a few characters a frame; whole when `run` is false. */
export function useStreamed(
  full: string,
  run: boolean,
  onDone?: () => void,
): { text: string; done: boolean } {
  const [count, setCount] = useState(run ? 0 : full.length);
  // biome-ignore lint/correctness/useExhaustiveDependencies: onDone is the caller's, called once.
  useEffect(() => {
    if (!run) {
      setCount(full.length);
      return;
    }
    setCount(0);
    let written = 0;
    const timer = window.setInterval(() => {
      written = Math.min(full.length, written + CHARS_PER_TICK);
      setCount(written);
      if (written >= full.length) {
        window.clearInterval(timer);
        onDone?.();
      }
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [full, run]);
  return { text: full.slice(0, count), done: count >= full.length };
}

/** One line of the agent in the conversation: plain text on the left, as its answers read. */
export function AgentLine({
  full,
  run,
  onDone,
  className,
}: {
  full: string;
  run: boolean;
  onDone?: () => void;
  className?: string;
}) {
  const { text, done } = useStreamed(full, run, onDone);
  return (
    <p className={cn("max-w-[64ch] text-ui leading-relaxed text-fg", className)}>
      {/* The whole line for a reader; the streamed one for the eye. */}
      <span className="sr-only">{full}</span>
      <span aria-hidden>
        {text}
        {done ? null : <span className="convo-caret" />}
      </span>
    </p>
  );
}

/**
 * Run `update` as a view transition that carries the card `cardId` from where it is now to where
 * it is after the update (the pile to the workspace and back). Without view transitions, or with
 * reduced motion, the update runs as it is.
 */
export function morphCard(
  root: HTMLElement | null,
  cardId: string,
  update: () => void,
  reduced: boolean,
) {
  const start = (
    document as Document & {
      startViewTransition?: (callback: () => void) => { finished: Promise<void> };
    }
  ).startViewTransition?.bind(document);
  const find = () => root?.querySelector<HTMLElement>(`[data-card="${cardId}"]`) ?? null;
  if (!start || reduced) {
    update();
    return;
  }
  const before = find();
  if (before) before.style.viewTransitionName = FOCUS_NAME;
  let after: HTMLElement | null = null;
  const transition = start(() => {
    if (before) before.style.viewTransitionName = "";
    flushSync(update);
    after = find();
    if (after) after.style.viewTransitionName = FOCUS_NAME;
  });
  void transition.finished.finally(() => {
    if (after) after.style.viewTransitionName = "";
  });
}

/** The thread of a card as the workspace shows it, read while the workspace is open. */
export function useCardThread(projectId: string, threadId: string | null) {
  const [messages, setMessages] = useState<MessageDto[] | null>(null);
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const read = useCallback(async () => {
    if (!threadId) return;
    const thread = await readAgentThreadAction({ projectId, threadId }).catch(() => null);
    if (!thread?.ok) return;
    setMessages(thread.messages);
    setOpen(thread.thread.open);
    setFailure(thread.thread.lastError);
  }, [projectId, threadId]);
  useEffect(() => {
    setMessages(null);
    setOpen(false);
    setFailure(null);
    void read();
  }, [read]);
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => void read(), THREAD_POLL_MS);
    return () => window.clearInterval(timer);
  }, [open, read]);
  const send = useCallback(
    async (text: string) => {
      if (!threadId) return "No card is open.";
      const sent = await sendAgentMessageAction({ projectId, threadId, text }).catch(() => ({
        ok: false as const,
        error: "Could not reach the server. Check your connection and try again.",
      }));
      if (!sent.ok) return sent.error;
      setOpen(true);
      await read();
      return null;
    },
    [projectId, threadId, read],
  );
  return { messages, working: open, failure, send };
}

/**
 * A card opened in place: the card itself, its details shown, and under it the conversation that
 * belongs to it (the thread of the run that made the card). The page's text box writes into that
 * thread while the card is open.
 */
export function CardWorkspace({
  projectId,
  card,
  viewerId,
  thread,
  onAct,
  onDismiss,
  onClose,
}: {
  projectId: string;
  card: NeedsYouCard;
  viewerId: string;
  thread: ReturnType<typeof useCardThread>;
  onAct: (cardId: string, input: CardActInput) => Promise<CardActResult>;
  onDismiss: (card: NeedsYouCard, action: CardDismissAction) => void;
  onClose: () => void;
}) {
  const messages = thread.messages ?? [];
  return (
    <div className="flex flex-col gap-3" data-card-workspace={card.id}>
      <Button
        size="sm"
        variant="ghost"
        className="-ml-2 self-start rounded-full text-fg-muted"
        onClick={onClose}
      >
        Back to the conversation
      </Button>
      <AgentCard
        projectId={projectId}
        card={card}
        size="large"
        onAct={onAct}
        onDismiss={onDismiss}
        linked
        linkedLabel="Working on it"
        defaultExpanded
      />
      <section
        aria-label={`The conversation on ${card.title}`}
        className="flex flex-col gap-3 pt-1"
      >
        <p className="text-xs text-fg-subtle">
          {messages.length > 0
            ? "The conversation on this card"
            : "No conversation on this card yet. Ask the agent about it below: it answers here."}
        </p>
        {messages.length > 0 || thread.working ? (
          <AgentChat
            messages={messages}
            viewerId={viewerId}
            working={thread.working}
            failure={thread.working ? null : thread.failure}
          />
        ) : null}
      </section>
    </div>
  );
}

/** One item of the conversation, which steps back while a card is in work. */
export function ConvoItem({
  children,
  dim,
  arrive,
  index = 0,
  className,
}: {
  children: ReactNode;
  dim?: boolean;
  arrive?: boolean;
  index?: number;
  className?: string;
}) {
  return (
    <li
      className={cn(arrive && "convo-arrive", dim && "convo-dim", className)}
      style={arrive ? ({ "--i": index } as React.CSSProperties) : undefined}
    >
      {children}
    </li>
  );
}
