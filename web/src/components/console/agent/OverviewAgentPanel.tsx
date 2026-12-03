"use client";

import { type ReactNode, useEffect, useRef } from "react";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { useAgentAsks } from "./AgentAsks";
import { AgentComposer } from "./AgentComposer";
import { NeedsYouCards } from "./NeedsYouCards";

/**
 * The project agent at the top of the Overview (plan decision overview-agent-panel), on a soft
 * backdrop: the waiting cards as the large stack, the composer right below. With no card it is
 * the composer alone with a heading and the suggested prompts. Enter asks in the background and
 * the answer arrives as a private card on the stack; Cmd+Enter opens the thread on the Agent page.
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
  const working = asks.state.asks.at(-1);
  return (
    <section
      aria-label="The project agent"
      className="surface-soft mb-6 flex flex-col items-center gap-5 px-4 py-8 sm:px-8"
      data-overview-agent
    >
      {cards.length > 0 ? (
        <div className="w-full max-w-3xl">
          <NeedsYouCards
            key={asks.state.arrived ?? "stack"}
            projectId={asks.projectId}
            cards={cards}
            onAct={asks.act}
          />
        </div>
      ) : (
        <header className="flex flex-col items-center gap-1 text-center">
          <h2 className="text-xl font-semibold text-fg">What can the agent do for you?</h2>
          <p className="text-ui text-fg-muted">
            It reads this project's traces, cost and quality, and brings back a card.
          </p>
        </header>
      )}
      {notice}
      <div ref={composer} className="scroll-away w-full max-w-3xl" data-overview-composer>
        <AgentComposer
          empty={cards.length === 0}
          sending={asks.sending}
          error={asks.error}
          onSend={(text) => asks.ask(text, "background")}
          onSendHere={(text) => asks.ask(text, "interactive")}
          hint={{ send: "ask in the background", here: "work with me here" }}
          placeholder="Ask the agent anything…"
        />
        {working ? (
          <p className="mt-2 text-xs text-fg-muted" aria-live="polite">
            Working on “{working.question}”: {working.status ?? "starting…"}
          </p>
        ) : null}
      </div>
    </section>
  );
}
