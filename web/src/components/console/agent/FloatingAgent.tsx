"use client";

import { Badge } from "@ratel/design-system/badge";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Kbd } from "@ratel/design-system/kbd";
import { Spinner } from "@ratel/design-system/spinner";
import { Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  askAgentInBackgroundAction,
  listAgentThreadsAction,
  readAgentThreadAction,
  sendAgentMessageAction,
} from "@/app/(console)/project/[projectId]/agent/actions";
import {
  actOnAgentCardAction,
  listAgentCardsAction,
} from "@/app/(console)/project/[projectId]/agent/card-actions";
import { agentHref } from "@/lib/agents/paths";
import {
  askStatus,
  CLOSED,
  isToggleKey,
  ownsShortcut,
  pillPhase,
  widgetReducer,
} from "@/lib/views/agent-widget/machine";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { AgentComposer, useIsMac } from "./AgentComposer";
import { type CardActInput, NeedsYouCards } from "./NeedsYouCards";

/** The rhythm of the shell's other reads (the analysis freshness): the waiting cards. */
const CARDS_POLL_MS = 30_000;
/** While a question works: its status line and its end. */
const ASK_POLL_MS = 3_000;

/**
 * The floating agent (plan decision floating-agent): a small pill at the bottom of each project
 * page. Cmd+E (Ctrl+E outside macOS) opens the waiting cards as a compact stack, a second press
 * the compact composer. Enter asks in the background: the composer closes, the pill shows the
 * run's latest step, and the answer arrives as a private card on top of the stack. Cmd+Enter sends
 * and opens the thread on the Agent page. The states live in `lib/views/agent-widget/machine.ts`.
 */
export function FloatingAgent({ projectId }: { projectId: string }) {
  const router = useRouter();
  const mac = useIsMac();
  const [state, dispatch] = useReducer(widgetReducer, CLOSED);
  const [cards, setCards] = useState<NeedsYouCard[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLButtonElement>(null);

  const waiting = useMemo(() => cards.filter((card) => card.actions.length > 0), [cards]);
  const shown = useMemo(() => {
    const arrived = waiting.find((card) => card.id === state.arrived);
    return arrived ? [arrived, ...waiting.filter((card) => card !== arrived)] : waiting;
  }, [waiting, state.arrived]);
  const phase = pillPhase(state, waiting.length);
  const modKey = mac ? "⌘" : "Ctrl+";

  const loadCards = useCallback(async () => {
    const listed = await listAgentCardsAction({ projectId });
    if (listed.ok) setCards(listed.cards);
    return listed.ok ? listed.cards : [];
  }, [projectId]);

  // The cards now, then at the shell's rhythm while the tab shows; the questions still running.
  useEffect(() => {
    void loadCards();
    void listAgentThreadsAction({ projectId, status: "open" }).then((listed) => {
      if (!listed.ok) return;
      const asks = listed.threads
        .filter((thread) => thread.private)
        .map((thread) => ({ threadId: thread.id, question: thread.title, status: null }));
      if (asks.length) dispatch({ type: "resume", asks });
    });
    return whileVisible(() => void loadCards(), CARDS_POLL_MS);
  }, [projectId, loadCards]);

  // Each running question: its latest step, and its private card once it ends.
  const running = state.asks.map((ask) => ask.threadId).join(",");
  useEffect(() => {
    if (!running) return;
    const check = async () => {
      for (const threadId of running.split(",")) {
        const read = await readAgentThreadAction({ projectId, threadId });
        if (!read.ok) continue;
        if (read.thread.open) {
          dispatch({ type: "status", threadId, status: askStatus(read.messages) });
          continue;
        }
        const listed = await loadCards();
        const card = listed.find((candidate) => candidate.threadId === threadId);
        dispatch({ type: "finished", threadId, cardId: card?.id ?? null });
      }
    };
    return whileVisible(() => void check(), ASK_POLL_MS);
  }, [running, projectId, loadCards]);

  // Cmd+E toggles; Escape closes. A text field of the page keeps its own keys.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const focus = document.activeElement as HTMLElement | null;
      const focusInfo = focus
        ? {
            tagName: focus.tagName,
            isContentEditable: focus.isContentEditable,
            inWidget: root.current?.contains(focus) ?? false,
          }
        : null;
      if (isToggleKey(event, mac) && ownsShortcut(focusInfo)) {
        event.preventDefault();
        dispatch({ type: "toggle", cards: waiting.length });
        return;
      }
      // An open dialog of the page owns Escape.
      if (
        event.key === "Escape" &&
        state.view !== "closed" &&
        !document.querySelector('[role="dialog"], [role="alertdialog"]')
      ) {
        dispatch({ type: "escape" });
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mac, waiting.length, state.view]);

  // Closing hands the focus back to the pill when it was inside the widget.
  const wasOpen = useRef(false);
  useEffect(() => {
    const open = state.view !== "closed";
    if (wasOpen.current && !open && root.current?.contains(document.activeElement)) {
      pill.current?.focus();
    }
    wasOpen.current = open;
  }, [state.view]);

  async function ask(text: string, how: "background" | "open"): Promise<boolean> {
    setSending(true);
    setError(null);
    const sent =
      how === "background"
        ? await askAgentInBackgroundAction({ projectId, text })
        : await sendAgentMessageAction({ projectId, text });
    setSending(false);
    if (!sent.ok) {
      setError(sent.error);
      return false;
    }
    dispatch({ type: "sent", how, threadId: sent.threadId, question: text });
    if (how === "open") router.push(agentHref(projectId, sent.threadId));
    return true;
  }

  async function onAct(cardId: string, input: CardActInput) {
    const result = await actOnAgentCardAction({ projectId, cardId, ...input });
    await loadCards();
    return result;
  }

  const latest = state.asks.at(-1);
  return (
    <div
      ref={root}
      className="pointer-events-none fixed inset-x-0 bottom-4 z-panel flex flex-col items-center gap-2 px-4"
      data-floating-agent={state.view}
    >
      {state.view === "cards" ? (
        <section
          aria-label="Waiting cards"
          className="pointer-events-auto flex w-full max-w-xl flex-col gap-1"
        >
          <NeedsYouCards
            key={state.arrived ?? "stack"}
            projectId={projectId}
            cards={shown}
            onAct={onAct}
            size="compact"
          />
          <p className="surface-glass self-center rounded-full px-3 py-1 text-xs text-fg-muted">
            Press <Kbd>{modKey}E</Kbd> again to chat instead
          </p>
        </section>
      ) : null}
      {state.view === "composer" ? (
        <section aria-label="Ask the agent" className="pointer-events-auto w-full max-w-xl">
          <AgentComposer
            size="compact"
            autoFocus
            empty={false}
            sending={sending}
            error={error}
            onSend={(text) => ask(text, "background")}
            onSendAndOpen={(text) => ask(text, "open")}
            hint={{ send: "in the background", open: "open the thread" }}
            className="surface-glass p-2"
          />
        </section>
      ) : null}
      {state.view === "expanded" ? (
        <section
          aria-label="Questions at work"
          className="surface-glass pointer-events-auto flex w-full max-w-md flex-col gap-2 p-3"
        >
          {state.asks.map((item) => (
            <div key={item.threadId} className="flex flex-col gap-1">
              <p className="text-ui text-fg">{item.question}</p>
              <p className="flex items-center gap-2 text-xs text-fg-muted">
                <Spinner /> {item.status ?? "Starting…"}
              </p>
              <Link
                href={agentHref(projectId, item.threadId)}
                className={cn(buttonVariants({ size: "sm" }), "self-end rounded-full")}
              >
                Open thread
              </Link>
            </div>
          ))}
        </section>
      ) : null}
      <button
        ref={pill}
        type="button"
        onClick={() => dispatch({ type: "click", cards: waiting.length })}
        aria-expanded={state.view !== "closed"}
        aria-label={pillLabel(phase, waiting.length, state.asks.length)}
        className="surface-glass pointer-events-auto flex h-9 max-w-md items-center gap-2 rounded-full px-3 text-ui text-fg outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        {phase === "working" ? (
          <>
            <Spinner />
            <span className="truncate" aria-live="polite">
              {latest?.status ?? "Starting…"}
            </span>
            {state.asks.length > 1 ? <Badge>{state.asks.length}</Badge> : null}
          </>
        ) : (
          <>
            <Sparkles
              aria-hidden
              className={cn("size-4", phase === "cards" ? "text-accent-mark" : "text-fg-subtle")}
            />
            <span>Ask the agent</span>
            {phase === "cards" ? <Badge tone="accent">{waiting.length}</Badge> : null}
            <Kbd>{modKey}E</Kbd>
          </>
        )}
      </button>
    </div>
  );
}

function pillLabel(phase: string, cards: number, asks: number): string {
  if (phase === "working")
    return `The agent works on ${asks === 1 ? "your question" : `${asks} questions`}. Show the work.`;
  if (phase === "cards")
    return `Ask the agent. ${cards} ${cards === 1 ? "card waits" : "cards wait"}.`;
  return "Ask the agent";
}

/** Run `tick` every `ms` while the tab shows, and once when it shows again. */
function whileVisible(tick: () => void, ms: number): () => void {
  const timer = window.setInterval(() => {
    if (document.visibilityState === "visible") tick();
  }, ms);
  const onVisible = () => {
    if (document.visibilityState === "visible") tick();
  };
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
