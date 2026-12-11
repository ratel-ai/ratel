"use client";

import { BadgerMark } from "@ratel/design-system/badger-mark";
import { cn } from "@ratel/design-system/cn";
import { usePrefersReducedMotion } from "@ratel/design-system/use-prefers-reduced-motion";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { RecentWorkRow } from "@/lib/agents/cards/recent-work";
import { pageExamples } from "@/lib/views/agent-chat/examples";
import { currentApprovals } from "@/lib/views/agent-chat/turns";
import { cardTopic } from "@/lib/views/home/card-topic";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { useAgentAsks } from "./AgentAsks";
import { AgentComposer } from "./AgentComposer";
import { AgentChat } from "./AgentMessage";
import { InlineApproval } from "./AgentSmallChat";
import { AgentWorkingArea } from "./AgentWorkingArea";
import { NeedsYouCards } from "./NeedsYouCards";
import { OverviewBriefing, RecentWork } from "./OverviewBriefing";
import {
  CardWorkspace,
  ConvoItem,
  morphCard,
  useArrival,
  useCardThread,
} from "./OverviewConversation";
import { useWorkDock } from "./useWorkDock";

/**
 * The project agent at the top of the Overview (plan decision overview-agent-panel). While cards
 * wait it is the large stack on the page itself, never a card around the cards: the agent's
 * portrait (the brand's engraved badger on its paper) and how many cards wait, the stack, then the
 * composer right below. Reply on a card links that composer to the card: the focus goes to it,
 * one line above its text names the card, and a send goes to the card's thread; the card then
 * becomes its mini card in the working area, the tray between the stack and the composer that
 * shows what the agent works on in the background, a reply or a question, and comes back from it
 * when the agent is done. With no card and no conversation it is small, right under the briefing:
 * the agent's mark, a one-line title, the compact composer and the suggested prompts. Enter works
 * with the member here; Cmd+Enter asks in the background and the answer arrives as a private card
 * on the stack.
 * One IntersectionObserver tells the floating pill when the composer leaves the screen, so the
 * pill fades in (while work runs it also shows once the working area is scrolled away, `useWorkDock`); the composer's own move up is a scroll-driven animation (`.scroll-away`).
 */
export function OverviewAgentPanel({
  initial,
  notice,
  briefing = null,
  recent = [],
}: {
  /** The cards the server read, shown until the page reads them itself. */
  initial: NeedsYouCard[];
  /** The agent's briefing above the cards: one sentence on the window's runs. */
  briefing?: string | null;
  /** What the agent's cards came to lately, under the stack. */
  recent?: readonly RecentWorkRow[];
  /** The agent's limit state, when a cap warns or refused. */
  notice?: ReactNode;
}) {
  const asks = useAgentAsks();
  // The composer's node as state: the observer follows the node that is in the page now.
  const [composer, setComposer] = useState<HTMLDivElement | null>(null);
  const setOnScreen = asks?.setOverviewComposer;

  useEffect(() => {
    const target = composer;
    if (!target || !setOnScreen) return;
    const observer = new IntersectionObserver(([entry]) =>
      setOnScreen(entry?.isIntersecting ?? false),
    );
    observer.observe(target);
    return () => {
      observer.disconnect();
      setOnScreen(null);
    };
  }, [composer, setOnScreen]);

  // The working area's node, and its dock: scrolled away while work runs, the pill takes over.
  const [tray, setTray] = useState<HTMLDivElement | null>(null);
  const working = (asks?.work.length ?? 0) > 0;
  useWorkDock(tray, working, asks?.setOverviewWorkArea);

  // The card opened in place, by id: the conversation's workspace while it is open.
  const [focusId, setFocusId] = useState<string | null>(null);
  // Over a conversation the stack folds to one line, until the member opens it.
  const [folded, setFolded] = useState(true);
  const reduced = usePrefersReducedMotion();
  const panel = useRef<HTMLElement>(null);

  // Before the page read the cards itself: what the server read, without the dismissed ones.
  const cards = asks
    ? asks.loaded
      ? asks.waiting
      : initial.filter((card) => card.actions.length > 0 && !asks.away.includes(card.id))
    : initial;
  const arrive = useArrival(asks?.projectId ?? "", cards);
  const focused = cards.find((card) => card.id === focusId) ?? null;
  const thread = useCardThread(asks?.projectId ?? "", focused?.threadId ?? null);
  // A card that left the conversation (accepted, dismissed) closes its workspace.
  useEffect(() => {
    if (focusId && asks?.loaded && !focused) setFocusId(null);
  }, [focusId, focused, asks?.loaded]);

  const openCard = useCallback(
    (card: NeedsYouCard) => {
      morphCard(panel.current, card.id, () => setFocusId(card.id), reduced);
      requestAnimationFrame(() =>
        document.querySelector<HTMLTextAreaElement>("[data-overview-composer] textarea")?.focus(),
      );
    },
    [reduced],
  );
  const closeCard = useCallback(() => {
    if (!focusId) return;
    morphCard(panel.current, focusId, () => setFocusId(null), reduced);
  }, [focusId, reduced]);
  useEffect(() => {
    if (!focusId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) closeCard();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [focusId, closeCard]);

  if (!asks) return null;
  const waits = cards.length > 0;
  // The member's own conversation on this page (work with me here), under the cards.
  const session = asks.state.session;
  // The thread as read is the session's, unless the HUD shows background work.
  const read = asks.session && asks.session.threadId === session?.threadId ? asks.session : null;
  const sessionMessages = read?.messages ?? [];
  const pending = (read?.approvals ?? []).filter((a) => a.status === "pending");
  const shown = currentApprovals(read?.approvals ?? [], sessionMessages);
  const animate = arrive === true;
  // Nothing to show but the text box: it says who it talks to, and takes little room.
  const idle = !waits && !session;

  const composerBlock = (
    <div
      ref={setComposer}
      className="flex w-full flex-col gap-2"
      data-overview-composer
      style={{ viewTransitionName: "agent-composer" }}
    >
      {focused ? (
        <FocusedComposer key={focused.id} card={focused} thread={thread} onClose={closeCard} />
      ) : (
        <AgentComposer
          empty={false}
          // Examples only for an empty conversation: with cards, the cards are what to start from.
          examples={idle ? pageExamples("overview") : undefined}
          size={idle ? "compact" : "full"}
          sending={asks.sending}
          error={asks.error}
          onSend={(text) => asks.ask(text, "background")}
          onSendHere={(text) => asks.ask(text, "interactive")}
          hint={{ send: "ask in the background", here: "work with me here" }}
          placeholder={waits ? "Ask about these, or anything else…" : "Ask, or tell it what to do…"}
        />
      )}
    </div>
  );

  return (
    <section
      ref={panel}
      aria-label="The project agent"
      className="flex w-full flex-1 flex-col"
      data-overview-agent
    >
      {notice ? <div className={cn("mb-4", focused && "convo-dim")}>{notice}</div> : null}
      {briefing ? (
        <OverviewBriefing
          briefing={briefing}
          className={cn(idle ? "mb-6" : "mb-8", animate && "convo-arrive", focused && "convo-dim")}
        />
      ) : null}
      {/*
       * The cards come first. Over a conversation they stay at the top of the column while it
       * scrolls, folded to one line until the member opens them again.
       */}
      {waits ? (
        focused ? (
          <div className="mb-6">
            <CardWorkspace
              card={focused}
              projectId={asks.projectId}
              viewerId={asks.viewerId ?? ""}
              thread={thread}
              onAct={asks.act}
              onDismiss={asks.dismiss}
              onClose={closeCard}
            />
          </div>
        ) : (
          <div
            className={cn("mb-6", session && "sticky top-0 z-panel bg-app pt-2 pb-3")}
            data-agent-stack={session ? "sticky" : ""}
          >
            <div className={cn(animate && "convo-arrive")}>
              <NeedsYouCards
                key={asks.state.arrived ?? "stack"}
                projectId={asks.projectId}
                cards={cards}
                onAct={asks.act}
                onDismiss={asks.dismiss}
                onReply={openCard}
                linkedId={null}
                dismissErrors={asks.dismissErrors}
                title="Waiting for you"
                condensed={Boolean(session) && folded}
                onFold={session ? setFolded : undefined}
              />
            </div>
          </div>
        )
      ) : null}
      {focused ? null : <RecentWork rows={recent} className="mb-8" />}
      {session ? (
        <ol className="flex flex-col gap-6" aria-label="The conversation">
          <ConvoItem dim={Boolean(focused)} arrive={animate} index={1}>
            {sessionMessages.length > 0 ? (
              <AgentChat
                messages={sessionMessages}
                viewerId={asks.viewerId ?? ""}
                working={session.working && pending.length === 0}
                failure={session.working ? null : (read?.failure ?? null)}
              />
            ) : (
              <p className="text-ui text-fg-muted">Starting…</p>
            )}
            {shown.map((approval) => (
              <InlineApproval key={approval.id} approval={approval} onDecide={asks.decide} />
            ))}
          </ConvoItem>
        </ol>
      ) : null}
      {/*
       * The text box stays at the foot of the screen while the conversation scrolls under it;
       * with a short conversation it sits at the bottom of the column. With nothing above it but
       * the briefing it is not a dock: it follows the briefing.
       */}
      <div
        className={cn(idle ? "max-w-2xl" : "sticky bottom-0 z-panel mt-auto pt-10 pb-5")}
        data-agent-dock
      >
        {idle ? null : (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 bg-gradient-to-t from-app from-50% to-transparent"
          />
        )}
        <div className="relative flex w-full flex-col">
          {idle ? (
            <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-fg">
              <BadgerMark className="h-3 w-auto shrink-0" />
              Ask the project agent
            </h2>
          ) : null}
          <AgentWorkingArea
            ref={setTray}
            items={asks.work}
            open={working || asks.minimizing}
            docked={working && asks.overviewWorkArea === false}
          />
          {composerBlock}
        </div>
      </div>
    </section>
  );
}

/** The page's text box while a card is open: it takes the card's color and writes into its thread. */
function FocusedComposer({
  card,
  thread,
  onClose,
}: {
  card: NeedsYouCard;
  thread: ReturnType<typeof useCardThread>;
  onClose: () => void;
}) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const topic = cardTopic(card);
  return (
    <AgentComposer
      empty={false}
      sending={sending}
      working={thread.working}
      error={error}
      onSend={async () => false}
      replyTo={{ topic, title: card.title }}
      replyLabel="Working on"
      replyHint="send, the agent answers on this card"
      replyEscHint="back to the conversation"
      onReply={async (text) => {
        setSending(true);
        setError(null);
        const failed = await thread.send(text);
        setSending(false);
        setError(failed);
        return failed === null;
      }}
      onClearReply={onClose}
    />
  );
}
