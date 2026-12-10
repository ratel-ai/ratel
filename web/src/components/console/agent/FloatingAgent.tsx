"use client";

import { BadgerMark } from "@ratel/design-system/badger-mark";
import { cn } from "@ratel/design-system/cn";
import { Kbd } from "@ratel/design-system/kbd";
import { Spinner } from "@ratel/design-system/spinner";
import { usePrefersReducedMotion } from "@ratel/design-system/use-prefers-reduced-motion";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { pageIdentity } from "@/lib/agents/page/context";
import { agentHref } from "@/lib/agents/paths";
import { pageExamples } from "@/lib/views/agent-chat/examples";
import {
  type Ask,
  askStatus,
  isToggleKey,
  ownsShortcut,
  pillHidden,
  pillPhase,
  pillText,
} from "@/lib/views/agent-widget/machine";
import { cardTopic } from "@/lib/views/home/card-topic";
import { type SessionThread, useAgentAsks } from "./AgentAsks";
import { WORK_TARGET } from "./AgentCardMinimize";
import { AgentComposer, useIsMac } from "./AgentComposer";
import { AgentSmallChat } from "./AgentSmallChat";
import { NeedsYouCards } from "./NeedsYouCards";

/**
 * The floating agent (plan decision floating-agent): a small pill at the bottom of each project
 * page. A click on it and Cmd+E (Ctrl+E outside macOS) are one gesture: open, or close what is
 * open. Open is the small chat while the member has a session, else the box with the waiting
 * cards over it; New in the small chat leaves the session for the box (`widgetReducer`). Enter works with the
 * member here: the composer closes, the route stays, the agent works on this page, and the small
 * chat opens at once with its steps and its answer. Cmd+Enter asks in the background: the pill shows
 * the run's latest step, and the answer arrives as a private card on top of the stack. Escape
 * closes what is open; a click outside closes all but the small chat. Reply on a card of the stack opens the composer under the
 * stack, linked to the card: a send goes to the card's thread and the card becomes the pill, which
 * then shows the work, and comes back from it when the agent is done; Escape in the linked composer removes only the link. On the Overview the
 * pill fades out while the page's own composer is on screen: the panel's working area shows the
 * background work there, and the pill takes it over when the member scrolls that area away
 * (`pillHidden`, `useWorkDock`). While that composer is on screen Cmd+E goes to it. The state is `AgentAsks`'s.
 */
export function FloatingAgent({ away = false }: { away?: boolean } = {}) {
  const mac = useIsMac();
  const pathname = usePathname();
  const asks = useAgentAsks();
  const root = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLButtonElement>(null);
  const view = asks?.state.view ?? "closed";
  // Open, the widget is one place: the waiting cards, when there are some, over the box.
  const boxShown = view === "composer" || view === "cards";
  // The widget's text box went away: what it answered goes with it.
  const boxWasShown = useRef(false);
  const unlinkReply = asks?.unlinkReply;
  useEffect(() => {
    if (boxWasShown.current && !boxShown) unlinkReply?.();
    boxWasShown.current = boxShown;
  }, [boxShown, unlinkReply]);
  // On the Overview's setup the page shows the cards: the agent opens on its box, not a stack.
  const count = asks?.overviewSetup ? 0 : (asks?.waiting.length ?? 0);
  // On the Overview the page's own composer takes the pill's place, and the panel's working area
  // shows the background work. The pill takes the work over once that area is scrolled away.
  // On the Agent page the page is the chat: the widget stays mounted, with its state, out of view.
  const hidden = away
    ? true
    : asks
      ? pillHidden(asks.state, {
          overviewComposer: asks.overviewComposer,
          workArea: asks.overviewWorkArea,
        })
      : false;

  const pageComposer = asks?.overviewComposer === true && !asks.state.session;

  // Work that starts (a question sent, a reply's card that lands) shows on the pill: one beat.
  const reducedMotion = usePrefersReducedMotion();
  const work = asks?.state.asks.length ?? 0;
  const workBefore = useRef(work);
  useEffect(() => {
    const started = work > workBefore.current;
    workBefore.current = work;
    if (!started || reducedMotion) return;
    pill.current?.animate?.(
      [{ transform: "scale(1)" }, { transform: "scale(1.08)" }, { transform: "scale(1)" }],
      { duration: 320, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  }, [work, reducedMotion]);
  const dispatch = asks?.dispatch;

  // Cmd+E toggles; Escape closes. A text field of the page keeps its own keys.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (away) return;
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
        // The Overview's own composer is on the screen: the key goes to it, also while the
        // pill shows background work. An interactive session keeps the key, as before.
        if (pageComposer) {
          document.querySelector<HTMLElement>("[data-overview-composer] textarea")?.focus();
          return;
        }
        dispatch?.({ type: "toggle", cards: count });
        return;
      }
      // An open dialog of the page owns Escape.
      if (
        event.key === "Escape" &&
        view !== "closed" &&
        !document.querySelector('[role="dialog"], [role="alertdialog"]')
      ) {
        dispatch?.({ type: "escape" });
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mac, count, view, pageComposer, dispatch, away]);

  // A click outside closes the cards and the box, as a popover does. A dialog of the page keeps its
  // clicks. The small chat is work in progress: it stays across clicks and pages, until Hide or
  // Escape.
  useEffect(() => {
    if (view === "closed" || view === "chat") return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      // Read before the widget's own handlers: a press on a moving pile ends the move, and the card
      // pressed may be drawn anew, no longer in the widget, by the time the press got here.
      if (!target || root.current?.contains(target)) return;
      // So does a toast: Undo of a dismissed card must not close the stack.
      if (
        (target as HTMLElement).closest?.(
          '[role="dialog"], [role="alertdialog"], [role="menu"], [data-toaster]',
        )
      )
        return;
      dispatch?.({ type: "escape" });
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [view, dispatch]);

  const words = usePillWords(asks, pathname);

  // Closing hands the focus back to the pill when it was inside the widget.
  const wasOpen = useRef(false);
  useEffect(() => {
    const open = view !== "closed";
    if (wasOpen.current && !open && root.current?.contains(document.activeElement)) {
      pill.current?.focus();
    }
    wasOpen.current = open;
  }, [view]);

  if (!asks) return null;
  const { state, projectId, waiting, sending, error } = asks;
  const phase = pillPhase(state, waiting.length);
  const stackCards = asks.overviewSetup ? 0 : waiting.length;
  const modKey = mac ? "⌘" : "Ctrl+";
  const replyProps = {
    replyTo: asks.replyTo ? { topic: cardTopic(asks.replyTo), title: asks.replyTo.title } : null,
    onReply: (text: string) =>
      asks.sendReply(
        text,
        // The card as it shows in the widget's pile.
        root.current?.querySelector(`[data-card="${asks.replyTo?.id}"]`) ?? null,
      ),
    onClearReply: asks.unlinkReply,
  };
  const composerProps = {
    size: "compact" as const,
    autoFocus: true,
    empty: false,
    placeholder: "Ask, or tell it what to do on this page…",
    sending,
    error,
    onSend: (text: string) => asks.ask(text, "background"),
    onSendHere: (text: string) => asks.ask(text, "interactive"),
    hint: { send: "ask in the background", here: "work with me here" },
    className: "surface-glass p-2",
    ...replyProps,
  };
  return (
    <div
      ref={root}
      className={cn(
        "pointer-events-none fixed inset-x-0 bottom-4 z-panel flex flex-col items-center gap-2 px-4",
        "transition-[opacity,translate] duration-200 ease-enter motion-reduce:transition-none",
        hidden && "translate-y-3 opacity-0",
      )}
      data-floating-agent={state.view}
      data-hidden={hidden || undefined}
      inert={hidden}
    >
      {state.view === "cards" ? (
        <section
          aria-label="Waiting cards"
          className="hud-rise pointer-events-auto flex w-full max-w-xl flex-col gap-2"
          // The Overview's cards, with their look and their drag: one pile, no bar of badges.
          data-agent-hud=""
        >
          <NeedsYouCards
            key={state.arrived ?? "stack"}
            projectId={projectId}
            cards={waiting}
            onAct={asks.act}
            onDismiss={asks.dismiss}
            onReply={(card) => {
              asks.linkReply(card);
              // The focus goes to the box under the cards.
              requestAnimationFrame(() => root.current?.querySelector("textarea")?.focus());
            }}
            linkedId={asks.replyTo?.id ?? null}
            dismissErrors={asks.dismissErrors}
            bare
          />
        </section>
      ) : null}
      {boxShown ? (
        <section
          aria-label="Ask the agent"
          className={cn(
            "pointer-events-auto w-full max-w-xl",
            // Opened from the pill, the box grows out of it, where it was.
            "pill-grow",
          )}
        >
          {state.asks.length > 0 ? (
            <WorkRow
              asks={state.asks}
              projectId={projectId}
              onReopen={(threadId) => asks.dispatch({ type: "reopen", threadId })}
            />
          ) : null}
          <AgentComposer
            {...composerProps}
            // The examples of the page wait while cards show above the box.
            examples={
              state.view === "composer"
                ? pageExamples(pageIdentity(pathname, projectId)?.id ?? null)
                : undefined
            }
          />
        </section>
      ) : null}
      {/* On the Overview the session is the page's own conversation: the small chat waits. */}
      {state.view === "chat" && state.session && asks.overviewComposer !== true ? (
        <AgentSmallChat
          projectId={projectId}
          session={asks.session}
          question={state.session.question}
          working={state.session.working}
          sending={sending}
          error={error}
          onSend={(text) => asks.ask(text, "interactive")}
          onDecide={asks.decide}
          onClose={() => asks.dispatch({ type: "escape" })}
          onNew={() => asks.dispatch({ type: "new", cards: stackCards })}
        />
      ) : null}
      <button
        ref={pill}
        type="button"
        // The box takes the pill's place while it is open; the pill comes back when it closes.
        hidden={boxShown}
        // The pill under the stack opens the box. On the Overview's setup the page shows the
        // cards itself, so the pill goes to the box at once.
        onClick={() => asks.dispatch({ type: "click", cards: stackCards })}
        aria-expanded={state.view !== "closed"}
        aria-label={`${words}. Open the agent.`}
        // Where the background work shows: a reply's card lands here, from any surface.
        {...{ [WORK_TARGET]: "" }}
        className={cn(
          // Nearly one width, so it does not jump at each change of its words.
          "pill-in surface-glass pointer-events-auto flex h-9 w-72 max-w-full items-center gap-2 rounded-full px-3 text-ui text-fg outline-none focus-visible:ring-2 focus-visible:ring-focus",
          // It answers the pointer: up a little under it, down a little when pressed.
          "transition-[translate,scale] duration-150 ease-out hover:-translate-y-px active:scale-[0.97] motion-reduce:transition-none",
        )}
      >
        {phase === "working" ? (
          <Spinner />
        ) : (
          // Ratel's mark, in its own cream: whose agent it is, never a state.
          <BadgerMark className="h-[0.6875rem] w-auto shrink-0 text-brand-cream" />
        )}
        {/* One thing at a time, the most pressing; a new one fades in. */}
        <span
          key={words}
          className="pill-words min-w-0 flex-1 truncate text-left"
          aria-live="polite"
        >
          {words}
        </span>
        <Kbd>{modKey}E</Kbd>
      </button>
    </div>
  );
}

/**
 * What the agent works on while the box is open: one chip per work, with its question and its
 * latest step. A chat the member left opens again in the small chat; a question asked in the
 * background opens its thread.
 */
function WorkRow({
  asks,
  projectId,
  onReopen,
}: {
  asks: readonly Ask[];
  projectId: string;
  onReopen: (threadId: string) => void;
}) {
  const chip =
    "surface-glass flex h-8 max-w-full min-w-0 items-center gap-2 rounded-full px-3 text-xs outline-none transition-[translate] duration-150 ease-out hover:-translate-y-px focus-visible:ring-2 focus-visible:ring-focus motion-reduce:transition-none";
  return (
    <ul aria-label="The agent works on" className="mb-2 flex flex-wrap gap-1.5">
      {asks.map((item) => {
        const content = (
          <>
            <Spinner />
            <span className="max-w-48 truncate text-fg">{item.question}</span>
            <span className="max-w-48 truncate text-fg-muted" aria-live="polite">
              {item.status ?? "Starting…"}
            </span>
          </>
        );
        return (
          <li key={item.threadId} className="min-w-0">
            {item.here ? (
              <button
                type="button"
                className={chip}
                title="Open the chat"
                onClick={() => onReopen(item.threadId)}
              >
                {content}
              </button>
            ) : (
              <Link
                href={agentHref(projectId, item.threadId)}
                className={chip}
                title="Open the thread"
              >
                {content}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The least time a pill's words stay, unless the agent waits for the member. */
const STEADY_MS = 2_500;
/** How long the pill says that a work ended. */
const DONE_MS = 4_000;

/**
 * What the pill says now (`pillText`): what the agent waits for, its work, what just ended, a
 * chat, the cards, or one thing it can do on this page. The words change at most once in
 * `STEADY_MS`, so the pill does not flicker.
 */
function usePillWords(asks: ReturnType<typeof useAgentAsks>, pathname: string): string {
  const state = asks?.state;
  const session = state?.session ?? null;
  const thread = asks?.session?.threadId === session?.threadId ? asks?.session : null;
  const pending = thread?.approvals.find((approval) => approval.status === "pending");
  const askWaits = state?.asks.some((ask) => ask.status === APPROVAL_WAITS) ?? false;
  const approval = pending ? pending.operationId : askWaits ? "" : null;
  const working = [
    ...(session?.working ? [sessionStatus(thread ?? null)] : []),
    ...(state?.asks.map((ask) => ask.status) ?? []),
  ];

  // A work that ends says so for a moment: where its answer is.
  const busy = working.length > 0;
  const chat = session !== null && !session.working;
  const cards = asks?.overviewSetup ? 0 : (asks?.waiting.length ?? 0);
  const [done, setDone] = useState<string | null>(null);
  const wasBusy = useRef(busy);
  // Read at the moment the work ends: the cards there were while it ran, and the chat.
  const cardsBefore = useRef(cards);
  const now = useRef({ chat, cards });
  now.current = { chat, cards };
  useEffect(() => {
    const ended = wasBusy.current && !busy;
    wasBusy.current = busy;
    if (busy) setDone(null);
    if (!ended) return;
    const at = now.current;
    setDone(
      at.chat ? "your answer is in the chat" : at.cards > cardsBefore.current ? "a new card" : "",
    );
    const timer = window.setTimeout(() => setDone(null), DONE_MS);
    return () => window.clearTimeout(timer);
  }, [busy]);
  useEffect(() => {
    if (!busy) cardsBefore.current = cards;
  }, [busy, cards]);

  const projectId = asks?.projectId ?? "";
  const suggestion =
    pageExamples(pageIdentity(pathname, projectId)?.id ?? null).find((example) => example.acts)
      ?.label ?? null;
  const text = pillText({ approval, working, done, chat, cards, suggestion });

  const [shown, setShown] = useState(text);
  const changed = useRef(0);
  useEffect(() => {
    if (text === shown) return;
    const wait = approval !== null ? 0 : Math.max(0, changed.current + STEADY_MS - Date.now());
    const timer = window.setTimeout(() => {
      changed.current = Date.now();
      setShown(text);
    }, wait);
    return () => window.clearTimeout(timer);
  }, [text, shown, approval]);
  return shown;
}

const APPROVAL_WAITS = "Waits for your approval";

/** The interactive run's latest step, or that it waits for the member's approval. */
function sessionStatus(session: SessionThread | null): string {
  if (!session) return "Starting…";
  if (session.approvals.some((approval) => approval.status === "pending")) {
    return "Waits for your approval";
  }
  return askStatus(session.messages);
}
