"use client";

import { cn } from "@ratel/design-system/cn";
import Image from "next/image";
import { type ReactNode, useEffect, useRef } from "react";
import { pageExamples } from "@/lib/views/agent-chat/examples";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { useAgentAsks } from "./AgentAsks";
import { AgentComposer } from "./AgentComposer";
import { NeedsYouCards } from "./NeedsYouCards";

/**
 * The project agent at the top of the Overview (plan decision overview-agent-panel), one card the
 * page's width, with the agent's portrait (the brand's engraved badger on its paper); then the waiting cards as the large stack, the composer right below. With no
 * card it is a one-line title, the composer and the suggested prompts. Enter works with the member
 * here; Cmd+Enter asks in the background and the answer arrives as a private card on the stack.
 * One IntersectionObserver tells the floating pill when the composer leaves the screen, so the
 * pill fades in; the composer's own move up is a scroll-driven animation (`.scroll-away`).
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
  const composer = useRef<HTMLDivElement>(null);
  const setOnScreen = asks?.setOverviewComposer;

  useEffect(() => {
    const target = composer.current;
    if (!target || !setOnScreen) return;
    const observer = new IntersectionObserver(([entry]) =>
      setOnScreen(entry?.isIntersecting ?? false),
    );
    observer.observe(target);
    return () => {
      observer.disconnect();
      setOnScreen(null);
    };
  }, [setOnScreen]);

  if (!asks) return null;
  const cards = asks.loaded ? asks.waiting : initial.filter((card) => card.actions.length > 0);
  const working = asks.state.session?.working
    ? `Working with you on “${asks.state.session.question}”`
    : workingLine(asks.state.asks.at(-1));
  const composerBlock = (
    <div ref={composer} className="scroll-away flex w-full flex-col gap-2" data-overview-composer>
      <AgentComposer
        inset
        empty={false}
        examples={pageExamples("overview")}
        sending={asks.sending}
        error={asks.error}
        onSend={(text) => asks.ask(text, "background")}
        onSendHere={(text) => asks.ask(text, "interactive")}
        hint={{ send: "ask in the background", here: "work with me here" }}
        placeholder="Ask, or tell it what to do…"
      />
      {working ? (
        <p className="truncate text-xs text-fg-muted" aria-live="polite">
          {working}
        </p>
      ) : null}
    </div>
  );
  return (
    <section
      aria-label="The project agent"
      className="surface-card mb-8 flex w-full flex-col gap-6 overflow-hidden p-5 sm:p-7"
      data-overview-agent
    >
      {cards.length > 0 ? (
        <>
          <header className="flex items-center gap-3">
            <AgentPortrait className="size-9 rounded-lg" />
            <h2 className="text-ui font-medium text-fg">The project agent needs you</h2>
          </header>
          <NeedsYouCards
            key={asks.state.arrived ?? "stack"}
            projectId={asks.projectId}
            cards={cards}
            onAct={asks.act}
          />
          {notice}
          {composerBlock}
        </>
      ) : (
        <div className="grid gap-6 lg:grid-cols-12 lg:gap-10">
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
              <h2 className="text-2xl leading-[1.15] font-semibold tracking-[-0.02em] text-balance text-fg">
                What should we look at today?
              </h2>
              <p className="max-w-[44ch] text-ui leading-relaxed text-fg-muted">
                The agent reads this project's traces, cost and quality. Ask it a question, or have
                it change what you see.
              </p>
              {notice}
            </div>
          </div>
          <div className="flex items-center lg:col-span-7">{composerBlock}</div>
        </div>
      )}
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

/** What a background question is at, while one runs. */
function workingLine(latest: { question: string; status: string | null } | undefined) {
  return latest ? `${latest.status ?? "Starting"}: “${latest.question}”` : null;
}
