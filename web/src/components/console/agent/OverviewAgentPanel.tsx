"use client";

import { cn } from "@ratel/design-system/cn";
import Image from "next/image";
import { type ReactNode, useEffect, useState } from "react";
import { pageExamples } from "@/lib/views/agent-chat/examples";
import { cardTopic } from "@/lib/views/home/card-topic";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { useAgentAsks } from "./AgentAsks";
import { AgentComposer } from "./AgentComposer";
import { AgentWorkingArea } from "./AgentWorkingArea";
import { NeedsYouCards } from "./NeedsYouCards";
import { useWorkDock } from "./useWorkDock";

/**
 * The project agent at the top of the Overview (plan decision overview-agent-panel). While cards
 * wait it is the large stack on the page itself, never a card around the cards: the agent's
 * portrait (the brand's engraved badger on its paper) and how many cards wait, the stack, then the
 * composer right below. Reply on a card links that composer to the card: the focus goes to it,
 * one line above its text names the card, and a send goes to the card's thread; the card then
 * becomes its mini card in the working area, the tray between the stack and the composer that
 * shows what the agent works on in the background, a reply or a question, and comes back from it
 * when the agent is done. With no card it is one card the page's width: the portrait, a one-line
 * title, the composer and the suggested prompts. Enter works with the member
 * here; Cmd+Enter asks in the background and the answer arrives as a private card on the stack.
 * One IntersectionObserver tells the floating pill when the composer leaves the screen, so the
 * pill fades in (while work runs it also shows once the working area is scrolled away, `useWorkDock`); the composer's own move up is a scroll-driven animation (`.scroll-away`).
 */
export function OverviewAgentPanel({
  initial,
  notice,
}: {
  /** The cards the server read, shown until the page reads them itself. */
  initial: NeedsYouCard[];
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

  if (!asks) return null;
  // Before the page read the cards itself: what the server read, without the dismissed ones.
  const cards = asks.loaded
    ? asks.waiting
    : initial.filter((card) => card.actions.length > 0 && !asks.away.includes(card.id));
  const waits = cards.length > 0;
  const composerBlock = (
    <div
      ref={setComposer}
      className="scroll-away flex w-full flex-col gap-2"
      data-overview-composer
    >
      <AgentComposer
        // In the panel's card the field takes the page's color; on the page itself, the card's.
        inset={!waits}
        empty={false}
        examples={pageExamples("overview")}
        sending={asks.sending}
        error={asks.error}
        onSend={(text) => asks.ask(text, "background")}
        onSendHere={(text) => asks.ask(text, "interactive")}
        hint={{ send: "ask in the background", here: "work with me here" }}
        replyTo={
          asks.replyTo ? { topic: cardTopic(asks.replyTo), title: asks.replyTo.title } : null
        }
        onReply={(text) =>
          asks.sendReply(
            text,
            // The card as it shows in this panel's pile.
            composer
              ?.closest("[data-overview-agent]")
              ?.querySelector(`[data-card="${asks.replyTo?.id}"]`) ?? null,
          )
        }
        onClearReply={asks.unlinkReply}
        placeholder="Ask, or tell it what to do…"
      />
    </div>
  );
  // One tree for both states, so the composer is the same element when the last card leaves
  // or the first one comes: it keeps its text and the focus. With cards the panel is a column on
  // the page; with none it is one card, the words beside the composer.
  return (
    <section
      aria-label="The project agent"
      className={cn(
        "mb-8 w-full",
        waits
          ? "flex flex-col gap-4"
          : "surface-card grid gap-6 overflow-hidden p-5 sm:p-7 lg:grid-cols-12 lg:gap-10",
      )}
      data-overview-agent
    >
      {waits ? (
        <NeedsYouCards
          key={asks.state.arrived ?? "stack"}
          projectId={asks.projectId}
          cards={cards}
          onAct={asks.act}
          onDismiss={asks.dismiss}
          onReply={(card) => {
            asks.linkReply(card);
            composer?.querySelector("textarea")?.focus();
          }}
          linkedId={asks.replyTo?.id ?? null}
          dismissErrors={asks.dismissErrors}
          title="The project agent needs you"
          leading={<AgentPortrait className="size-7 rounded-md" />}
        />
      ) : (
        <div className="flex items-center gap-6 lg:col-span-5">
          {/* The portrait stands on the card's bottom edge and runs its full height. */}
          <div className="relative hidden w-32 shrink-0 self-stretch sm:block">
            <Image
              src="/agent/portrait.png"
              alt=""
              aria-hidden
              width={364}
              height={487}
              draggable={false}
              className="pointer-events-none absolute -bottom-7 left-0 h-[calc(100%+2.75rem)] w-auto max-w-none select-none"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            {/* The focus lands here when the last card leaves the stack. */}
            <h2
              tabIndex={-1}
              data-card-stack-heading
              className="text-2xl leading-[1.15] font-semibold tracking-[-0.02em] text-balance text-fg outline-none"
            >
              What should we look at today?
            </h2>
            <p className="max-w-[44ch] text-ui leading-relaxed text-fg-muted">
              The agent reads this project's traces, cost and quality. Ask it a question, or have it
              change what you see.
            </p>
            {notice}
          </div>
        </div>
      )}
      {waits ? notice : null}
      {/* The working area and the composer, one block: a closed area adds no gap. */}
      <div className={cn("flex flex-col", !waits && "justify-center lg:col-span-7")}>
        <AgentWorkingArea
          ref={setTray}
          items={asks.work}
          open={working || asks.minimizing}
          docked={working && asks.overviewWorkArea === false}
        />
        {composerBlock}
      </div>
    </section>
  );
}

/**
 * The agent's portrait: the engraved honey badger of the brand on its paper, cropped to the head
 * and the goggles, so it reads the same on a dark and a light page.
 */
function AgentPortrait({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("block bg-paper bg-no-repeat ring-1 ring-line", className)}
      style={{
        backgroundImage: "url(/agent/portrait.png)",
        backgroundSize: "138%",
        backgroundPosition: "60% 0%",
      }}
    />
  );
}
