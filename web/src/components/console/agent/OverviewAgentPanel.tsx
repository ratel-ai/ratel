"use client";

import { Sparkles } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { useAgentAsks } from "./AgentAsks";
import { AgentComposer } from "./AgentComposer";
import { NeedsYouCards } from "./NeedsYouCards";

/**
 * The project agent at the top of the Overview (plan decision overview-agent-panel), on the agent
 * stage (`agent-stage`: the brand's dot grid lit by a slowly drifting orb), the full page width: the waiting cards as the large stack, the composer right below. With no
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
  const working = asks.state.asks.at(-1);
  return (
    <section
      aria-label="The project agent"
      className="agent-stage mb-8 flex w-full flex-col gap-4 px-5 py-7 sm:px-8 sm:py-9"
      data-overview-agent
    >
      {cards.length > 0 ? (
        <div className="w-full">
          <NeedsYouCards
            key={asks.state.arrived ?? "stack"}
            projectId={asks.projectId}
            cards={cards}
            onAct={asks.act}
          />
        </div>
      ) : (
        <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="flex items-center gap-2 text-base font-semibold text-fg">
            <Sparkles aria-hidden className="size-4 text-accent-mark" />
            Ask the project agent
          </h2>
          <p className="text-xs text-fg-subtle">
            It reads this project's traces, cost and quality, and answers with a card.
          </p>
        </header>
      )}
      {notice}
      <div ref={composer} className="scroll-away w-full" data-overview-composer>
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
