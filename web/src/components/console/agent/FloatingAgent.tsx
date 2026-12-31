"use client";

import { Badge } from "@ratel/design-system/badge";
import { BadgerMark } from "@ratel/design-system/badger-mark";
import { cn } from "@ratel/design-system/cn";
import { Kbd } from "@ratel/design-system/kbd";
import { Spinner } from "@ratel/design-system/spinner";
import { closeAllToasts, useToastCount } from "@ratel/design-system/toast";
import { Tooltip } from "@ratel/design-system/tooltip";
import { usePrefersReducedMotion } from "@ratel/design-system/use-prefers-reduced-motion";
import { Check, Minus } from "lucide-react";
import { usePathname } from "next/navigation";
import {
  type FocusEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { readStoredFlag, writeStoredFlag } from "@/components/console/health/use-stored-flag";
import { pageIdentity } from "@/lib/agents/page/context";
import { pageExamples, pagePlaceholder } from "@/lib/views/agent-chat/examples";
import { AGENT_ASK_EVENT, type AgentAskDetail } from "@/lib/views/agent-widget/ask-request";
import { edgeLook, edgeRises, HIDE_HINT_KEY, hideHint } from "@/lib/views/agent-widget/edge";
import {
  type Answered,
  type Ask,
  answeredNow,
  askStatus,
  isNewChatKey,
  isToggleKey,
  ownsShortcut,
  pillMore,
  pillPhase,
  pillText,
} from "@/lib/views/agent-widget/machine";
import { cardTopic, topicWords } from "@/lib/views/home/card-topic";
import { countedCards, type NeedsYouCard } from "@/lib/views/home/needs-you";
import { relativeTimeLabel } from "@/lib/views/intents/adaptive-view";
import { type SessionThread, useAgentAsks } from "./AgentAsks";
import { HUD_BOX, HUD_WORK, WORK_TARGET } from "./AgentCardMinimize";
import { AgentComposer, useIsMac, useModKey } from "./AgentComposer";
import { AgentEdge } from "./AgentEdge";
import { CardToast, ContextHint } from "./AgentEdgeNotes";
import { AgentSmallChat } from "./AgentSmallChat";
import { useCardLook, usePaperOf } from "./CardLook";
import { PillPile } from "./hud/PillPile";
import { NeedsYouCards } from "./NeedsYouCards";
import { useToastDock } from "./toast-dock";
import { useEdgeNotes } from "./useEdgeNotes";

/**
 * The floating agent (plan decision floating-agent): a small pill at the bottom of each project
 * page. A click on it and Cmd+E (Ctrl+E outside macOS) are one gesture: open, or close what is
 * open. Open is the small chat while the member has a session, else the box with the waiting
 * cards over it; New in the small chat leaves the session for the box (`widgetReducer`). Enter works with the
 * member here: the composer closes, the route stays, the agent works on this page, and the small
 * chat opens at once with its steps and its answer. Cmd+Enter asks in the background: the pill shows
 * the run's latest step, and the answer arrives as a private card on top of the stack. Escape
 * closes what is open; a click outside closes all but the small chat. Reply on a card of the stack opens the composer under the
 * stack, linked to the card: a send asks for the card's next version, which takes its place; Escape
 * in the linked composer removes only the link. The state is `AgentAsks`'s.
 * On hover or keyboard focus the pill grows a little and a round Hide badge shows on its corner
 * (always, on a touch screen): Hide tucks the widget away under the bottom edge of the window, and
 * only a thin edge stays (`AgentEdge`). A click on the edge shows the pill; Cmd+E shows it and
 * opens the box in one motion, out of the edge. The member's Hide lasts (`AgentAsks`).
 */
export function FloatingAgent({ away = false }: { away?: boolean } = {}) {
  const mac = useIsMac();
  const modKey = useModKey();
  const pathname = usePathname();
  const asks = useAgentAsks();
  const look = useCardLook();
  const paperOf = usePaperOf();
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
  // The waiting cards open with the box on every page; on the Overview they fly from its pile.
  const count = asks?.waiting.length ?? 0;
  // Ratel's own card is in the pile only: the pill, the edge and its notes count the others.
  const counted = useMemo(() => countedCards(asks?.waiting ?? NO_CARDS), [asks?.waiting]);
  // On the Agent page the page is the chat: the widget stays mounted, with its state, out of view.
  const hidden = away;

  // Hide: the widget is tucked away, and its edge shows where the pill would.
  const tucked = asks?.state.tucked ?? false;
  const edgeShown = tucked && !hidden;
  const edge = useRef<HTMLButtonElement>(null);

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
  const setPileFront = asks?.setPileFront;
  // Opening from the edge takes what its note shows (`useEdgeNotes`): set once the notes are read.
  const openFromEdge = useRef<(() => void) | null>(null);

  // Cmd+E toggles; Cmd+Shift+O is New in the small chat; Escape closes. A text field of the page
  // keeps its own keys.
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
        if (tucked) openFromEdge.current?.();
        dispatch?.({ type: "toggle", cards: count });
        return;
      }
      if (view === "chat" && isNewChatKey(event, mac) && ownsShortcut(focusInfo)) {
        event.preventDefault();
        dispatch?.({ type: "new", cards: count, at: Date.now() });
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
  }, [mac, count, view, dispatch, away, tucked]);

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

  const holdsPile = look === "deck";
  const { words, more } = usePillWords(asks, holdsPile);
  // The pile is the HUD's only while it has cards: the last one gone, the page shows that
  // nothing waits, in its own place, and the HUD keeps the box alone.
  const hudCards = view === "cards" && count > 0;
  useCardsFlight(root, hudCards, reducedMotion);
  useHudExit(root, view, hudCards, reducedMotion);
  // The console's toasts sit on the widget, and follow it; on its edge while it is tucked away.
  useToastDock(root, hidden || !asks, edgeShown ? edge : null);
  const tuck = useTuck({ asks, tucked, edge, pill, modKey, count: counted.length });
  const notes = useEdgeNotes({
    tucked,
    open: view !== "closed",
    waiting: counted,
    loaded: asks?.loaded ?? false,
    firstHide: tuck.hint !== null,
    modKey,
    pathname,
    onFront: setPileFront ?? ignore,
    say: tuck.say,
  });
  // The text the box opens with (a hint's prompt), and where it grows from (the card toast).
  const [draft, setDraft] = useState("");
  const growOrigin = useRef<DOMRect | null>(null);
  openFromEdge.current = () => {
    const opening = notes.opening();
    setDraft(opening.draft);
    growOrigin.current = opening.origin;
  };
  useEffect(() => {
    if (!boxShown) setDraft("");
  }, [boxShown]);
  // A question handed over from the page (the tour's last step): the box opens with it, not sent.
  useEffect(() => {
    if (away) return;
    function onAsk(event: Event) {
      setDraft((event as CustomEvent<AgentAskDetail>).detail.draft);
      dispatch?.({ type: "ask", cards: count });
    }
    window.addEventListener(AGENT_ASK_EVENT, onAsk);
    return () => window.removeEventListener(AGENT_ASK_EVENT, onAsk);
  }, [away, dispatch, count]);
  useGrowFromEdge(root, tucked, view, reducedMotion, growOrigin);
  // With the cards open the toasts are the front of their pile: the cards step back as many.
  const toastsInFront = useToastCount();
  // Only a change moves them: the pill coming back into view does not replay it.
  const wordsBox = useRef<HTMLSpanElement>(null);
  const moreBox = useRef<HTMLSpanElement>(null);
  // New words come in: the system's ease-out. The count's pop has its own curve.
  useChangeMotion(wordsBox, words, WORDS_IN, 200, reducedMotion, "cubic-bezier(0.22, 1, 0.36, 1)");
  useChangeMotion(moreBox, more, COUNT_POP, 320, reducedMotion);

  // Closing hands the focus back to the pill when it was inside the widget.
  const wasOpen = useRef(false);
  useEffect(() => {
    const open = view !== "closed";
    if (wasOpen.current && !open && root.current?.contains(document.activeElement)) {
      pill.current?.focus();
    }
    wasOpen.current = open;
  }, [view]);

  const answered = useAnswered(asks?.state.answered ?? NO_ANSWERED, asks?.waiting ?? NO_CARDS);
  if (!asks) return null;
  const { state, projectId, waiting, sending, error } = asks;
  const phase = pillPhase(state, counted.length);
  const stackCards = waiting.length;
  const pageId = pageIdentity(pathname, projectId)?.id ?? null;
  // The examples of the page wait while cards show above the box.
  const examples = state.view === "composer" ? pageExamples(pageId) : undefined;
  const replyProps = {
    replyTo: asks.replyTo
      ? {
          // The words of the card it answers.
          topic: { ...cardTopic(asks.replyTo), label: topicWords(asks.replyTo, look)[0] },
          paper: paperOf(asks.replyTo),
          title: asks.replyTo.title,
        }
      : null,
    onReply: (text: string) => asks.sendReply(text),
    onClearReply: asks.unlinkReply,
    // A reply makes the card's next version, here, in its place.
    replyHint: "reply, the agent makes a new version of the card",
  };
  const composerProps = {
    size: "compact" as const,
    autoFocus: true,
    empty: false,
    // What the agent can do on this page, with a concrete verb.
    placeholder: pagePlaceholder(pageId),
    sending,
    error,
    onSend: (text: string) => asks.ask(text, "background"),
    onSendHere: (text: string) => asks.ask(text, "interactive"),
    hint: { send: "ask in the background", here: "work with me here" },
    ...replyProps,
  };
  // Away by Hide, or in the box's place: the pill and its badge are not there.
  const pillAway = boxShown || view === "chat";
  return (
    <>
      {/* On a phone the open agent takes the page: the page steps back, and keeps its touches. */}
      {holdsPile && !hidden && state.view !== "closed" ? (
        <div aria-hidden className="hud-page-dim" />
      ) : null}
      <div
        ref={root}
        className={cn(
          // Centered on the page, beside the rail: it moves with the rail as it folds.
          "pointer-events-none fixed inset-x-0 bottom-4 z-panel flex flex-col items-center gap-2 px-4 md:left-60 md:[[data-rail=collapsed]_&]:left-12",
          "transition-[left,opacity,translate] duration-200 ease-enter motion-reduce:transition-none",
          hidden && "translate-y-3 opacity-0",
        )}
        data-floating-agent={state.view}
        data-hidden={hidden || undefined}
        inert={hidden}
      >
        {hudCards ? (
          <section
            aria-label="Waiting cards"
            className="hud-rise pointer-events-auto flex w-full max-w-xl flex-col gap-2"
            // The Overview's cards, with their look and their drag: one pile, no bar of badges.
            data-agent-hud=""
            // The pile unfolds once, when the HUD opens: a card that joins it later does not.
            onAnimationEnd={(event) => {
              if (event.animationName === "hud-pile-unfold") event.currentTarget.dataset.risen = "";
            }}
          >
            <NeedsYouCards
              // A card's next version opens the pile again, on top.
              key={asks.revisions.pinned ?? state.arrived ?? "stack"}
              projectId={projectId}
              cards={waiting}
              front={asks.pileFront}
              onFront={asks.setPileFront}
              onAct={asks.act}
              onDismiss={asks.dismiss}
              onSetup={() => dispatch?.({ type: "escape" })}
              onReply={(card) => {
                asks.linkReply(card);
                // The focus goes to the box under the cards.
                requestAnimationFrame(() => root.current?.querySelector("textarea")?.focus());
              }}
              linkedId={asks.replyTo?.id ?? null}
              dismissErrors={asks.dismissErrors}
              revisionFor={(card) => ({
                revising: card.id in asks.revisions.working,
                replaced: asks.revisions.replaced.includes(card.id),
              })}
              bare
              toastsInFront={toastsInFront}
              onShowCard={closeAllToasts}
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
            // A card answered from here goes to its chip over the box, and comes back from it.
            {...{ [HUD_BOX]: "" }}
          >
            {state.asks.length > 0 || answered.length > 0 ? (
              <WorkRow
                asks={state.asks}
                answered={answered}
                onReopen={(threadId) => asks.dispatch({ type: "reopen", threadId, at: Date.now() })}
                onPeek={(threadId) => asks.dispatch({ type: "peek", threadId })}
              />
            ) : null}
            <AgentComposer
              {...composerProps}
              // A new draft is a new box: the composer reads `initialDraft` once.
              key={draft}
              // A hint's prompt, when Cmd+E opened the box from it: in the box, not sent.
              initialDraft={draft}
              examples={examples}
              // The examples are chips of their own under the box: no frame around the two.
              floating
            />
          </section>
        ) : null}
        {/* On the Overview the session is the page's own conversation: the small chat waits. */}
        {/* Background work opened from its chip shows here too, on any page. */}
        {state.view === "chat" && state.peek ? (
          <AgentSmallChat
            background
            projectId={projectId}
            session={asks.session?.threadId === state.peek.threadId ? asks.session : null}
            question={state.peek.question}
            working={
              asks.session?.threadId === state.peek.threadId
                ? asks.session.open
                : state.asks.some((item) => item.threadId === state.peek?.threadId)
            }
            sending={sending}
            error={error}
            onSend={(text) => asks.ask(text, "interactive")}
            onDecide={asks.decide}
            onClose={() => asks.dispatch({ type: "escape" })}
            onNew={() => asks.dispatch({ type: "new", cards: stackCards, at: Date.now() })}
          />
        ) : state.view === "chat" && state.session ? (
          <AgentSmallChat
            projectId={projectId}
            session={asks.session?.threadId === state.session.threadId ? asks.session : null}
            question={state.session.question}
            working={state.session.working}
            sending={sending}
            error={error}
            onSend={(text) => asks.ask(text, "interactive")}
            onDecide={asks.decide}
            cards={waiting.filter((card) => card.threadId === state.session?.threadId)}
            onAct={asks.act}
            onDismiss={asks.dismiss}
            onClose={() => asks.dispatch({ type: "escape" })}
            onNew={() => asks.dispatch({ type: "new", cards: stackCards, at: Date.now() })}
          />
        ) : null}
        <div
          // The pill and its Hide badge: one place for the pointer, so the way to the badge keeps
          // the hover (`usePillActive`).
          hidden={pillAway}
          inert={tucked}
          // The tour's agent steps light the pill up (`tour-steps.ts`); tucked away, they drop.
          data-tour="project-agent"
          {...tuck.active.bind}
          className={cn(
            // As wide as the pill, so the badge stays on the pill's corner: the bound sits here, on
            // a box sized by the page. On the pill, a % bound does not count when this box measures
            // its content, so a long title made the box as wide as the whole title.
            "relative pointer-events-auto max-w-[min(22rem,100%)]",
            // Hide: down through the bottom edge of the window, as fast as things leave; back up
            // with the system's ease-out.
            tucked
              ? "invisible translate-y-[72px] [transition:translate_240ms_var(--ease-exit),visibility_0s_240ms]"
              : "[transition:translate_280ms_var(--ease-enter),visibility_0s]",
            // Shown from the edge: a second click of the same press does not open it.
            tuck.settling && "pointer-events-none",
            "motion-reduce:transition-none",
            holdsPile && "isolate",
          )}
        >
          {holdsPile && !pillAway ? <PillPile cards={waiting} front={asks.pileFront} /> : null}
          <button
            ref={pill}
            type="button"
            // The box, or the small chat, takes the pill's place while it is open; the pill comes
            // back when it closes.
            hidden={pillAway}
            // The pill opens the waiting cards with the box under them, or the box alone.
            onClick={() => asks.dispatch({ type: "click", cards: stackCards })}
            aria-expanded={state.view !== "closed"}
            aria-label={`${words}. Open the agent.`}
            // Where the background work shows: a reply's card lands here, from any surface; on the
            // edge while the widget is tucked away.
            {...(tucked ? {} : { [WORK_TARGET]: "" })}
            data-active={tuck.active.on || undefined}
            className={cn(
              // As wide as its words, between two bounds, and it eases to a new width. The key sits
              // as far from the right edge as from the top: the right padding is half the room left
              // around it; the mark, lighter, gets a little more on the left. Under the pointer or
              // the keyboard's focus it is 4 px higher, up from its bottom; its words stay put.
              "pill-in surface-glass pointer-events-auto flex h-10 w-max max-w-full min-w-56 items-center gap-2.5 rounded-full pr-2.5 pl-3.5 text-sm text-fg outline-none [interpolate-size:allow-keywords] focus-visible:ring-2 focus-visible:ring-focus data-active:h-11",
              holdsPile && "h-11 min-w-62 data-active:h-12",
              // It answers the pointer: down a little when pressed, on an ease-out. A new width or
              // height is a change of shape on the screen: it eases in and out.
              "[transition:translate_200ms_var(--ease-enter),scale_160ms_var(--ease-enter),width_220ms_cubic-bezier(0.77,0,0.175,1),height_240ms_var(--ease-enter)] active:scale-[0.97] motion-reduce:transition-none",
            )}
          >
            {phase === "working" ? (
              <Spinner />
            ) : (
              // Ratel's mark, in its own cream: whose agent it is, never a state.
              <BadgerMark className="h-3 w-auto shrink-0 text-brand-cream" />
            )}
            {/* One thing at a time, the most pressing; a new one fades in (`useChangeMotion`). */}
            <span ref={wordsBox} className="min-w-0 flex-1 truncate text-left" aria-live="polite">
              {words}
            </span>
            {more > 0 ? (
              // The other cards that wait, after the one the pill names; a new count pops.
              <span ref={moreBox} className="inline-flex shrink-0">
                <Badge tone="accent" className="px-1.5">
                  +{more}
                </Badge>
              </span>
            ) : null}
            <Kbd
              className={cn(
                // Round as the pill, and quiet: a hint, not a second control.
                "ml-auto shrink-0",
                modKey ? undefined : "invisible",
              )}
            >
              {modKey ?? "⌘"}E
            </Kbd>
          </button>
          <Tooltip content="Hide">
            <button
              type="button"
              aria-label="Hide the agent"
              onClick={(event) => tuck.hide(event.detail === 0)}
              data-shown={tuck.active.on || undefined}
              className={cn(
                // A round badge on the pill's top-right corner, half over its border, as a window's
                // close badge. It takes no room at rest and comes in, small to full, when the pill
                // is active; a touch screen has no hover, so there it always shows.
                "absolute -top-[7px] -right-[3px] z-1 grid size-[22px] place-items-center rounded-full border border-fg/20 bg-overlay/90 text-fg-muted shadow-overlay backdrop-blur-md outline-none",
                // Its target is larger than what it draws: 32 px.
                "before:absolute before:-inset-[5px] before:rounded-full before:content-['']",
                "pointer-events-none scale-60 opacity-0 [transition:opacity_120ms_ease-out,scale_180ms_var(--ease-enter),background-color_120ms,color_120ms]",
                "data-shown:pointer-events-auto data-shown:scale-100 data-shown:opacity-100 data-shown:[transition:opacity_140ms_ease-out_40ms,scale_200ms_var(--ease-enter)_40ms,background-color_120ms,color_120ms]",
                "[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:scale-100 [@media(hover:none)]:opacity-100",
                "hover:border-fg/30 hover:bg-selected hover:text-fg focus-visible:ring-2 focus-visible:ring-focus motion-reduce:transition-none",
              )}
            >
              <Minus aria-hidden className="size-[13px]" strokeWidth={2.5} />
            </button>
          </Tooltip>
        </div>
      </div>
      <AgentEdge
        ref={edge}
        shown={edgeShown}
        look={edgeLook({ cards: counted.length, modKey })}
        hint={tuck.hint}
        modKey={modKey}
        rises={tuck.rises}
        onShow={tuck.show}
        noted={notes.noted}
        notes={
          <>
            <CardToast
              ref={notes.toast.ref}
              card={notes.toast.title}
              paper={notes.toast.paper}
              heading={notes.toast.heading}
              modKey={modKey}
              onOpen={() => {
                openFromEdge.current?.();
                asks.dispatch({ type: "click", cards: stackCards });
              }}
              onHold={notes.toast.hold}
              onRelease={notes.toast.release}
            />
            <ContextHint words={notes.hint} onDismiss={notes.dismissHint} />
          </>
        }
      />
      {/* What Hide did, said once to a screen reader. */}
      <span role="status" aria-live="polite" className="sr-only">
        {tuck.said}
      </span>
    </>
  );
}

/**
 * What the agent works on while the box is open: one chip per work, with its question and its
 * latest step. A chat the member left opens again in the small chat; a question asked in the
 * background opens its thread.
 */
function WorkRow({
  asks,
  answered,
  onReopen,
  onPeek,
}: {
  asks: readonly Ask[];
  /** Finished chats the member left, shown a while: a click opens one again. */
  answered: readonly Answered[];
  onReopen: (threadId: string) => void;
  /** Background work: its thread in the small chat, where Open thread leads on. */
  onPeek: (threadId: string) => void;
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
          <li key={item.threadId} className="min-w-0" {...{ [HUD_WORK]: item.threadId }}>
            <button
              type="button"
              className={chip}
              title="Open the chat"
              onClick={() => (item.here ? onReopen(item.threadId) : onPeek(item.threadId))}
            >
              {content}
            </button>
          </li>
        );
      })}
      {answered.map((item) => (
        <li key={item.threadId} className="min-w-0">
          <button
            type="button"
            className={chip}
            title="Open the chat"
            onClick={() => onReopen(item.threadId)}
          >
            <Check aria-hidden className="size-3.5 shrink-0 text-success" />
            <span className="max-w-48 truncate text-fg">{item.question}</span>
            <span className="shrink-0 text-fg-muted" suppressHydrationWarning>
              answered {relativeTimeLabel(new Date(item.at), new Date())}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * The finished chats to show over the box (`answeredNow`): not those that made a card, which the
 * card stands for. Read again every half minute, so one leaves after its ten minutes.
 */
function useAnswered(answered: readonly Answered[], waiting: readonly NeedsYouCard[]): Answered[] {
  const [now, setNow] = useState(() => Date.now());
  const any = answered.length > 0;
  useEffect(() => {
    if (!any) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [any]);
  const carded = new Set(waiting.map((card) => card.threadId));
  return answeredNow(answered, now).filter((item) => !carded.has(item.threadId));
}

const NO_ANSWERED: readonly Answered[] = [];
const NO_CARDS: readonly NeedsYouCard[] = [];

/**
 * On the Overview the cards are on the page: opened, the HUD takes them from there. Its front card
 * starts where the page's is and flies into place, while the page's pile steps back and its room
 * closes, so the widgets under it move up. Closed, a copy of the HUD's cards flies back while the
 * room opens again. Off screen, or with reduced motion, the HUD's cards rise as on other pages.
 */
function useCardsFlight(
  root: RefObject<HTMLDivElement | null>,
  open: boolean,
  reducedMotion: boolean,
) {
  // The flight back still on its way, if any: opened again, it stops where it is, so one copy of
  // the cards shows at a time and the page's pile is not given back while the HUD has it.
  const flyingBack = useRef<(() => DOMRect | null) | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    // The page's pile (where the cards fly from and back to), and its room: the pile with its
    // recap and arrows, all of which the HUD has while it is open.
    const source = document.querySelector<HTMLElement>("[data-overview-agent] [data-deck]");
    const room = source?.closest<HTMLElement>("[data-card-stack]") ?? source;
    const target = root.current?.querySelector<HTMLElement>("[data-agent-hud] [data-hud-deck]");
    // Its room as it is now (it may be opening again), before the flight back stops.
    const roomNow = room
      ? ([room.offsetHeight, getComputedStyle(room).marginBottom] as const)
      : null;
    const midway = flyingBack.current?.() ?? null;
    flyingBack.current = null;
    if (!source || !room || !target || !roomNow) {
      // Nothing takes the pile: a stopped flight back gives it to the page now.
      if (room) {
        room.style.overflow = "";
        delete room.dataset.lent;
      }
      return;
    }
    const ms = reducedMotion ? 0 : FLIGHT_MS;
    // The cards come from where they are: the copy on its way back, or the page's pile.
    const from = midway ?? source.getBoundingClientRect();
    const margin = getComputedStyle(room).marginBottom;
    // In the Overview's grid the agent's cell keeps its rows: the widgets under it come up
    // instead, as far as the room it gives.
    const given = roomNow[0] + (Number.parseFloat(roomNow[1]) || 0);
    const lifts = liftWidgetsUnder(room, given);
    room.dataset.lent = "";
    room.style.overflow = "hidden";
    const closing = room.animate(
      [
        { height: `${roomNow[0]}px`, marginBottom: roomNow[1] },
        { height: "0px", marginBottom: "0px" },
      ],
      { duration: ms, easing: FLIGHT_EASE, fill: "forwards" },
    );
    // A widget that came up stands over the agent's cell, whose rows it now covers: over its
    // hover and focus too (`hover:z-1` of the grid's cells).
    const lifted = lifts.map(({ cell, by }) =>
      cell.animate(
        [
          { translate: "0 0", zIndex: 2 },
          { translate: `0 ${-by}px`, zIndex: 2 },
        ],
        {
          duration: ms,
          easing: FLIGHT_EASE,
          fill: "forwards",
        },
      ),
    );
    // Where the HUD's cards are, for the flight back: their place once they have landed.
    let last = target.getBoundingClientRect();
    // Measured only at rest: a box in flight is not where it lands.
    const measure = () => {
      if (target.isConnected && target.getAnimations().length === 0) {
        last = target.getBoundingClientRect();
      }
    };
    const watch = new ResizeObserver(measure);
    watch.observe(target);
    if (ms > 0 && inView(from)) {
      // The HUD's own rise would fight the flight; the cards behind still unfold.
      for (const motion of target.closest("section")?.getAnimations() ?? []) motion.cancel();
      const arrive = target.animate(
        [
          { transformOrigin: "top left", transform: flight(last, from) },
          { transformOrigin: "top left", transform: "none" },
        ],
        { duration: ms, easing: FLIGHT_EASE },
      );
      arrive.finished.then(measure, () => {});
    }
    const zIndex = root.current ? getComputedStyle(root.current).zIndex : "50";

    return () => {
      watch.disconnect();
      // Its room comes back: the widgets move down to give it.
      closing.cancel();
      for (const motion of lifted) motion.cancel();
      const home = source.getBoundingClientRect();
      const height = room.offsetHeight;
      const reopen = [
        room.animate(
          [
            { height: "0px", marginBottom: "0px" },
            { height: `${height}px`, marginBottom: margin },
          ],
          { duration: ms, easing: FLIGHT_EASE },
        ),
        ...lifts.map(({ cell, by }) =>
          cell.animate(
            [
              { translate: `0 ${-by}px`, zIndex: 2 },
              { translate: "0 0", zIndex: 2 },
            ],
            {
              duration: ms,
              easing: FLIGHT_EASE,
            },
          ),
        ),
      ];
      let stopped = false;
      let ghost: HTMLElement | null = null;
      flyingBack.current = () => {
        stopped = true;
        const at = ghost?.isConnected ? ghost.getBoundingClientRect() : null;
        ghost?.remove();
        for (const motion of reopen) motion.cancel();
        return at;
      };
      const settle = () => {
        if (stopped) return;
        flyingBack.current = null;
        room.style.overflow = "";
        // The copy and the page's pile look the same: one gives way to the other at once.
        room.style.transition = "none";
        delete room.dataset.lent;
        void room.offsetWidth;
        room.style.transition = "";
      };
      // The last card gone, nothing flies back: the page's own empty pile shows at once.
      const emptied = !target.querySelector("article");
      if (ms === 0 || emptied || !source.isConnected || !inView(home) || last.width === 0) {
        reopen[0]?.finished.then(settle, settle);
        return;
      }
      // A copy of the HUD's cards (React has taken them away) flies back to the page.
      ghost = document.createElement("div");
      ghost.dataset.agentHud = "";
      ghost.setAttribute("aria-hidden", "true");
      Object.assign(ghost.style, {
        position: "fixed",
        left: `${last.left}px`,
        top: `${last.top}px`,
        width: `${last.width}px`,
        zIndex,
        pointerEvents: "none",
      });
      ghost.append(copyOf(target));
      document.body.append(ghost);
      // Its place and its width change, not its scale: the words keep their size and wrap as
      // they will on the page, so the copy lands as the page's pile and gives way to it unseen.
      const back = ghost.animate(
        [
          { left: `${last.left}px`, top: `${last.top}px`, width: `${last.width}px` },
          { left: `${home.left}px`, top: `${home.top}px`, width: `${home.width}px` },
        ],
        { duration: ms, easing: FLIGHT_EASE, fill: "forwards" },
      );
      const done = () => {
        settle();
        ghost?.remove();
      };
      back.finished.then(done, done);
    };
  }, [open, root, reducedMotion]);
}

/**
 * The widgets of the Overview's grid under the agent's cell, and how far each comes up when the
 * cell's content gives `given` px: by the room under it, never into another widget. A cell keeps
 * its rows (the grid places each by row), so they move by a translate while the HUD is open.
 * Only on the wide grid; on one column the page flows up by itself.
 */
function liftWidgetsUnder(room: HTMLElement, given: number): { cell: HTMLElement; by: number }[] {
  const agent = room.closest<HTMLElement>("[data-grid-card]");
  const grid = agent?.parentElement;
  if (!agent || !grid || getComputedStyle(grid).gridAutoRows === "auto") return [];
  // The content already taller than its cell scrolls: the room it gives starts under the cell.
  const scroller = agent.firstElementChild as HTMLElement | null;
  const overflow = scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : 0;
  const free = Math.max(0, given - overflow);
  if (free === 0) return [];
  const cells = [...grid.children]
    .filter((cell): cell is HTMLElement => cell instanceof HTMLElement)
    .map((cell) => ({ cell, box: cell.getBoundingClientRect() }))
    .sort((a, b) => a.box.top - b.box.top);
  const agentBox = agent.getBoundingClientRect();
  const gap = Number.parseFloat(getComputedStyle(grid).rowGap) || 0;
  const lift = new Map<HTMLElement, number>([[agent, free]]);
  for (const { cell, box } of cells) {
    if (cell === agent) continue;
    // What stands right above it, in its columns: it comes up as far as the least of them.
    const above = cells.filter(
      (other) =>
        other.cell !== cell &&
        other.box.bottom <= box.top + 1 &&
        other.box.left < box.right - 1 &&
        other.box.right > box.left + 1,
    );
    // Each one above lets it up by as far as it comes up, plus the room between them.
    const by =
      box.top >= agentBox.bottom - 1 && above.length > 0
        ? Math.min(
            free,
            ...above.map(
              (other) =>
                (lift.get(other.cell) ?? 0) + Math.max(0, box.top - gap - other.box.bottom),
            ),
          )
        : 0;
    lift.set(cell, by);
  }
  lift.delete(agent);
  return [...lift].filter(([, by]) => by > 0).map(([cell, by]) => ({ cell, by }));
}

const FLIGHT_MS = 420;
const FLIGHT_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";

/** The transform that puts a box drawn at `at` onto `onto`, from its top left corner. */
function flight(at: DOMRect, onto: DOMRect): string {
  return `translate(${onto.left - at.left}px, ${onto.top - at.top}px) scale(${onto.width / at.width})`;
}

function inView(rect: DOMRect): boolean {
  return rect.height > 0
    ? rect.bottom > 0 && rect.top < window.innerHeight
    : rect.top > 0 && rect.top < window.innerHeight;
}

const WORDS_IN: Keyframe[] = [
  { opacity: 0, translate: "0 3px" },
  { opacity: 1, translate: "0 0" },
];
const COUNT_POP: Keyframe[] = [
  { scale: 1, easing: "cubic-bezier(0.34, 1.56, 0.64, 1)" },
  { scale: 1.2, offset: 0.4 },
  { scale: 1 },
];

/**
 * A short motion when `value` changes while the element shows. Not on its first draw, and not
 * when it shows again (a CSS animation would replay then, when the pill comes back).
 */
function useChangeMotion(
  box: RefObject<HTMLElement | null>,
  value: unknown,
  keyframes: Keyframe[],
  ms: number,
  reducedMotion: boolean,
  easing = "ease-out",
) {
  const before = useRef(value);
  useEffect(() => {
    if (Object.is(before.current, value)) return;
    before.current = value;
    const element = box.current;
    if (reducedMotion || !element || element.getClientRects().length === 0) return;
    element.animate(keyframes, { duration: ms, easing });
  }, [box, value, keyframes, ms, reducedMotion, easing]);
}

/** The least time a pill's words stay, unless the agent waits for the member. */
const STEADY_MS = 2_500;
/** How long the pill says that a work ended. */
const DONE_MS = 4_000;
/** How long an idle pill keeps one way of saying so before the next. */
const IDLE_TURN_MS = 20_000;
/** Before the first read of the cards the pill cannot say that nothing waits. */
const NOT_READ = { title: "", index: 0, total: 0, here: true };

/**
 * What the pill says now (`pillText`): what the agent waits for, its work, what just ended, a
 * chat, the cards, or that it is idle. The words change at most once in
 * `STEADY_MS`, so the pill does not flicker.
 */
function usePillWords(
  asks: ReturnType<typeof useAgentAsks>,
  /** The pile shows on the pill (the look `deck`). */
  holdsPile: boolean,
): { words: string; more: number } {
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
  const asked = countedCards(asks?.waiting ?? NO_CARDS);
  const cards = asked.length;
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

  const top = asked[0];
  const card = top ? { title: top.title, decide: top.kind === "proposal" } : null;
  // Idle, the pill takes turns between a few ways of saying so, slowly, while the tab shows.
  const step = asks?.waiting.find(({ setup }) => setup?.progress);
  const setup = step?.setup?.progress
    ? { title: step.title, here: asks?.overviewSetup === true, ...step.setup.progress }
    : asks && !asks.loaded
      ? NOT_READ
      : null;
  const still = approval === null && !busy && done === null && !chat && cards === 0 && !setup;
  const [idle, setIdle] = useState(0);
  useEffect(() => {
    if (!still) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setIdle((at) => at + 1);
    }, IDLE_TURN_MS);
    return () => window.clearInterval(timer);
  }, [still]);
  const facts = { approval, working, done, chat, cards, card, holdsPile, setup, idle };
  const text = pillText(facts);
  const more = pillMore(facts);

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
  return { words: shown, more: shown === text ? more : 0 };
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

/** Where `node` is laid out in the viewport, without the transforms it or its parents have now. */
function laidOutRect(node: HTMLElement, root: HTMLElement): DOMRect | null {
  let top = 0;
  let left = 0;
  let at: HTMLElement | null = node;
  while (at && at !== root) {
    top += at.offsetTop;
    left += at.offsetLeft;
    at = at.offsetParent as HTMLElement | null;
  }
  if (at !== root) return null;
  const frame = root.getBoundingClientRect();
  return new DOMRect(frame.left + left, frame.top + top, node.offsetWidth, node.offsetHeight);
}

/** A copy of a node with what its canvases show: a clone of a canvas is empty. */
function copyOf(node: HTMLElement): HTMLElement {
  const copy = node.cloneNode(true) as HTMLElement;
  const drawn = node.querySelectorAll("canvas");
  copy.querySelectorAll("canvas").forEach((canvas, index) => {
    const from = drawn[index];
    if (from && from.width > 0 && from.height > 0) canvas.getContext("2d")?.drawImage(from, 0, 0);
  });
  return copy;
}

/** A copy of `nodes` where they were, over the page, which `motion` takes away. */
function exitCopy(
  parts: readonly { node: HTMLElement; rect: DOMRect }[],
  zIndex: string,
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions,
  origin: string,
) {
  if (parts.length === 0) return;
  const top = Math.min(...parts.map(({ rect }) => rect.top));
  const left = Math.min(...parts.map(({ rect }) => rect.left));
  const right = Math.max(...parts.map(({ rect }) => rect.right));
  const bottom = Math.max(...parts.map(({ rect }) => rect.bottom));
  const ghost = document.createElement("div");
  ghost.dataset.agentHud = "";
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  Object.assign(ghost.style, {
    position: "fixed",
    left: `${left}px`,
    top: `${top}px`,
    width: `${right - left}px`,
    height: `${bottom - top}px`,
    zIndex,
    pointerEvents: "none",
    transformOrigin: origin,
  });
  for (const { node, rect } of parts) {
    const copy = copyOf(node);
    // A copy has the text a field was drawn with, not what was typed in it.
    const typed = node.querySelectorAll("textarea");
    copy.querySelectorAll("textarea").forEach((field, index) => {
      field.value = typed[index]?.value ?? "";
    });
    copy.classList.remove("pill-grow", "hud-rise");
    // Nothing that looks for the box or a card finds the copy.
    copy.removeAttribute(HUD_BOX);
    for (const card of copy.querySelectorAll("[data-card]")) {
      card.removeAttribute("data-card");
      card.setAttribute("data-card-ghost", "");
    }
    Object.assign(copy.style, {
      position: "absolute",
      left: `${rect.left - left}px`,
      top: `${rect.top - top}px`,
      width: `${rect.width}px`,
      margin: "0",
    });
    ghost.append(copy);
  }
  document.body.append(ghost);
  const motion = ghost.animate(keyframes, { ...options, fill: "forwards" });
  const done = () => ghost.remove();
  motion.finished.then(done, done);
}

/**
 * The HUD leaves the way it came: closed, the box and the cards over it go back into the pill (the
 * reverse of `pill-grow`) while the pill comes back. When the last card leaves, it sinks and fades
 * as any card that leaves the pile does. React takes them away at once: a copy of them, where they
 * were, does it. On the Overview the cards fly back to the page instead (`useCardsFlight`).
 */
function useHudExit(
  root: RefObject<HTMLElement | null>,
  open: string,
  hudCards: boolean,
  reducedMotion: boolean,
) {
  // What shows, and where it is laid out: kept up to date while it shows.
  const seen = useRef<{
    box: { node: HTMLElement; rect: DOMRect } | null;
    cards: { node: HTMLElement; rect: DOMRect } | null;
    front: { node: HTMLElement; rect: DOMRect } | null;
  }>({ box: null, cards: null, front: null });
  const last = useRef({ open, hudCards });
  useLayoutEffect(() => {
    const element = root.current;
    const was = last.current;
    last.current = { open, hudCards };
    const zIndex = element ? getComputedStyle(element).zIndex : "50";
    const { box, cards, front } = seen.current;
    if (!reducedMotion && was.open !== "closed" && open === "closed") {
      // Closed: back into the pill, from the box's bottom middle, where the pill is.
      const onOverview = document.querySelector("[data-overview-agent] [data-deck]") !== null;
      const parts = [box, onOverview ? null : cards].filter((part) => part !== null);
      exitCopy(
        parts,
        zIndex,
        [
          { opacity: 1, scale: "1" },
          { opacity: 0, scale: "0.38 0.3" },
        ],
        { duration: 170, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
        "50% 100%",
      );
    } else if (!reducedMotion && was.hudCards && !hudCards && open !== "closed" && front) {
      // The last card left: it sinks and fades, as one that leaves the pile does.
      exitCopy(
        [front],
        zIndex,
        [
          { opacity: 1, translate: "0 0", scale: "1" },
          { opacity: 0, translate: "0 16px", scale: "0.96" },
        ],
        { duration: 280, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
        "50% 0",
      );
    }
    if (!element || open === "closed") {
      seen.current = { box: null, cards: null, front: null };
      return;
    }
    const measure = () => {
      const pick = (node: HTMLElement | null) => {
        const rect = node ? laidOutRect(node, element) : null;
        return node && rect ? { node, rect } : null;
      };
      seen.current = {
        box: pick(element.querySelector<HTMLElement>(`[${HUD_BOX}]`)),
        cards: pick(element.querySelector<HTMLElement>("[data-agent-hud]")),
        front: pick(element.querySelector<HTMLElement>("[data-hud-deck] > [data-front]")),
      };
    };
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(element);
    for (const child of element.children) sizes.observe(child);
    const deck = element.querySelector("[data-hud-deck]");
    if (deck) sizes.observe(deck);
    // A card coming to the front changes nothing's size.
    const changes = new MutationObserver(measure);
    changes.observe(element, { subtree: true, attributes: true, attributeFilter: ["data-front"] });
    return () => {
      sizes.disconnect();
      changes.disconnect();
    };
  }, [root, open, hudCards, reducedMotion]);
}

/** How long the first-hide hint shows. */
const HINT_MS = 6_000;
/** A pointer that slips off the pill for a moment does not shrink it. */
const GRACE_MS = 180;
/** After the edge showed the pill: the rest of a double click does not press the pill. */
const SETTLE_MS = 300;
/** The box that opens out of the edge: from the edge's line, to its own size. */
const EDGE_LINE = { width: 176, height: 20 };
const FROM_EDGE_MS = 280;
const FROM_EDGE_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";

/**
 * Hide and its edge: the hover of the pill (`usePillActive`), Hide with its first-time hint, the
 * edge's click that shows the pill, and the edge's rise when a new card lands while tucked away.
 */
function useTuck({
  asks,
  tucked,
  edge,
  pill,
  modKey,
  count,
}: {
  asks: ReturnType<typeof useAgentAsks>;
  tucked: boolean;
  edge: RefObject<HTMLButtonElement | null>;
  pill: RefObject<HTMLButtonElement | null>;
  modKey: string | null;
  count: number;
}) {
  const dispatch = asks?.dispatch;
  const active = usePillActive(tucked);
  const touch = useHoverNone();
  const [hinting, setHinting] = useState(false);
  const [said, setSaid] = useState("");
  const [settling, setSettling] = useState(false);
  const focusEdge = useRef(false);

  // The hint goes after a while, or when the widget shows again. Hide sets it before the shared
  // state is tucked, so only a widget that was tucked and shows again ends it.
  useEffect(() => {
    if (!hinting) return;
    const timer = window.setTimeout(() => setHinting(false), HINT_MS);
    return () => window.clearTimeout(timer);
  }, [hinting]);
  const wasTucked = useRef(tucked);
  useEffect(() => {
    if (wasTucked.current && !tucked) setHinting(false);
    wasTucked.current = tucked;
  }, [tucked]);

  // Hidden with the keyboard: the focus goes to the edge, once it shows.
  useEffect(() => {
    if (!tucked || !focusEdge.current) return;
    focusEdge.current = false;
    edge.current?.focus({ preventScroll: true });
  }, [tucked, edge]);

  useEffect(() => {
    if (!settling) return;
    const timer = window.setTimeout(() => setSettling(false), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [settling]);

  // A new card while tucked away: the edge rises once (`edgeRises`).
  const loaded = asks?.loaded ?? false;
  const moment = useRef({ cards: count, tucked, loaded });
  const [rises, setRises] = useState(0);
  useEffect(() => {
    const now = { cards: count, tucked, loaded };
    if (edgeRises(moment.current, now)) setRises((value) => value + 1);
    moment.current = now;
  }, [count, tucked, loaded]);

  const hide = useCallback(
    (withKeyboard: boolean) => {
      // The hint shows the first time only, in this browser.
      if (!readStoredFlag(HIDE_HINT_KEY)) {
        writeStoredFlag(HIDE_HINT_KEY, true);
        setHinting(true);
      }
      focusEdge.current = withKeyboard;
      setSaid(touch ? "Agent hidden." : `Agent hidden. Press ${modKey ?? "⌘"}E to show it again.`);
      active.reset();
      dispatch?.({ type: "tuck" });
    },
    [dispatch, active, touch, modKey],
  );

  const show = useCallback(() => {
    const byKeyboard = edge.current?.matches(":focus-visible") ?? false;
    setSettling(true);
    setSaid("Agent shown.");
    dispatch?.({ type: "untuck" });
    // The focus goes with the member, to the pill, without growing it.
    if (byKeyboard) requestAnimationFrame(() => pill.current?.focus({ preventScroll: true }));
  }, [dispatch, edge, pill]);

  return {
    active,
    hide,
    show,
    settling,
    rises,
    said,
    say: setSaid,
    hint: hinting && tucked ? hideHint({ touch, modKey }) : null,
  };
}

/**
 * Whether the pill is active: under a mouse pointer, or with the keyboard's focus in it. The way
 * from the pill to its Hide badge keeps it: it ends `GRACE_MS` after the pointer leaves both.
 * Tucked away, it is never active.
 */
function usePillActive(tucked: boolean) {
  const [on, setOn] = useState(false);
  const grace = useRef<number | undefined>(undefined);
  const keyboard = useRef(false);
  const hovered = useRef(false);
  useEffect(() => () => window.clearTimeout(grace.current), []);
  useEffect(() => {
    if (tucked) setOn(false);
  }, [tucked]);
  const activate = useCallback(() => {
    window.clearTimeout(grace.current);
    if (!tucked) setOn(true);
  }, [tucked]);
  const release = useCallback(() => {
    window.clearTimeout(grace.current);
    grace.current = window.setTimeout(() => {
      if (!hovered.current && !keyboard.current) setOn(false);
    }, GRACE_MS);
  }, []);
  const reset = useCallback(() => {
    window.clearTimeout(grace.current);
    hovered.current = false;
    keyboard.current = false;
    setOn(false);
  }, []);
  const bind = {
    onPointerEnter: (event: ReactPointerEvent) => {
      if (event.pointerType !== "mouse") return;
      hovered.current = true;
      activate();
    },
    // A pill that shows again under a still pointer gets no enter: the first move counts.
    onPointerMove: (event: ReactPointerEvent) => {
      if (event.pointerType !== "mouse" || hovered.current) return;
      hovered.current = true;
      activate();
    },
    onPointerLeave: () => {
      hovered.current = false;
      release();
    },
    onFocus: (event: FocusEvent) => {
      keyboard.current = (event.target as HTMLElement).matches(":focus-visible");
      if (keyboard.current) activate();
    },
    onBlur: () => {
      keyboard.current = false;
      release();
    },
  };
  return { on: on && !tucked, bind, reset };
}

/** A screen with no hover (touch): the Hide badge always shows, and the hint says tap. */
function useHoverNone(): boolean {
  return useSyncExternalStore(subscribeHoverNone, readHoverNone, () => false);
}

function subscribeHoverNone(onChange: () => void): () => void {
  const query = window.matchMedia("(hover: none)");
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function readHoverNone(): boolean {
  return window.matchMedia("(hover: none)").matches;
}

/**
 * Cmd+E from tucked away: the box grows straight out of the edge's line (or the card toast), in its place, to its own
 * size, and its contents come in as it gets there. The pill is not drawn on the way.
 */
function useGrowFromEdge(
  root: RefObject<HTMLElement | null>,
  tucked: boolean,
  view: string,
  reducedMotion: boolean,
  /** Where it grows from instead of the edge's line (the card toast); used once. */
  origin: RefObject<DOMRect | null>,
) {
  const wasTucked = useRef(tucked);
  useLayoutEffect(() => {
    const was = wasTucked.current;
    wasTucked.current = tucked;
    const from = origin.current;
    origin.current = null;
    if (!was || tucked || view === "closed" || reducedMotion) return;
    const box = root.current?.querySelector<HTMLElement>(`[${HUD_BOX}]`);
    if (!box) return;
    // Its own growth out of the pill would fight this one.
    for (const motion of box.getAnimations()) motion.cancel();
    const to = box.getBoundingClientRect();
    if (to.width === 0 || to.height === 0) return;
    box.animate(
      [
        {
          transformOrigin: "50% 100%",
          translate: `0 ${(from?.bottom ?? window.innerHeight) - to.bottom}px`,
          scale: `${(from?.width ?? EDGE_LINE.width) / to.width} ${(from?.height ?? EDGE_LINE.height) / to.height}`,
        },
        { transformOrigin: "50% 100%", translate: "0 0", scale: "1 1" },
      ],
      { duration: FROM_EDGE_MS, easing: FROM_EDGE_EASE },
    );
    // Nobody reads squeezed words.
    for (const part of box.children) {
      part.animate([{ opacity: 0 }, { opacity: 0, offset: 0.35 }, { opacity: 1 }], {
        duration: FROM_EDGE_MS,
      });
    }
  }, [root, tucked, view, reducedMotion, origin]);
}

function ignore() {}
