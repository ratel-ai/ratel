"use client";

import { BadgerMark } from "@ratel/design-system/badger-mark";
import { cn } from "@ratel/design-system/cn";
import { type ReactNode, useEffect, useRef } from "react";
import { pageExamples } from "@/lib/views/agent-chat/examples";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { useAgentAsks } from "./AgentAsks";
import { AgentComposer } from "./AgentComposer";
import { NeedsYouCards } from "./NeedsYouCards";

/**
 * The project agent at the top of the Overview (plan decision overview-agent-panel), one card the
 * page's width: the agent's mark and its state (ready, working, cards waiting) on top; then the waiting cards as the large stack, the composer right below. With no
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
  const status = agentStatus(asks.state.asks.at(-1), asks.state.session, cards.length);
  const composerBlock = (
    <div ref={composer} className="scroll-away w-full" data-overview-composer>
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
    </div>
  );
  return (
    <section
      aria-label="The project agent"
      className="surface-card mb-8 flex w-full flex-col gap-6 p-5 sm:p-7"
      data-overview-agent
    >
      <header className="flex items-center gap-3">
        <span className="flex size-7 items-center justify-center rounded-lg bg-app text-fg ring-1 ring-line">
          <BadgerMark aria-hidden className="h-2.5 w-auto" />
        </span>
        <span className="text-ui font-medium text-fg">Project agent</span>
        <span
          className="flex min-w-0 items-center gap-2 text-xs text-fg-muted"
          aria-live="polite"
          data-agent-status={status.tone}
        >
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              status.tone === "working" &&
                "animate-pulse bg-accent-mark motion-reduce:animate-none",
              status.tone === "waiting" && "bg-accent-mark",
              status.tone === "ready" && "bg-success",
            )}
          />
          <span className="truncate">{status.label}</span>
        </span>
      </header>
      {cards.length > 0 ? (
        <>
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
          <div className="flex flex-col gap-3 lg:col-span-5">
            <h2 className="max-w-[16ch] text-3xl leading-[1.1] font-semibold tracking-[-0.02em] text-balance text-fg">
              What should we look at today?
            </h2>
            <p className="max-w-[42ch] text-ui leading-relaxed text-fg-muted">
              The agent reads this project's traces, cost and quality. Ask it a question, or have it
              change what you see: filter, open, compare.
            </p>
            {notice}
          </div>
          <div className="lg:col-span-7">{composerBlock}</div>
        </div>
      )}
    </section>
  );
}

type StatusTone = "ready" | "working" | "waiting";

/** One line of the agent's state, in the header: what it works on, what waits, or ready. */
function agentStatus(
  latest: { question: string; status: string | null } | undefined,
  session: { question: string; working: boolean } | null,
  waiting: number,
): { tone: StatusTone; label: string } {
  if (session?.working)
    return { tone: "working", label: `Working with you on “${session.question}”` };
  if (latest)
    return { tone: "working", label: `${latest.status ?? "Starting"}: “${latest.question}”` };
  if (waiting > 0)
    return {
      tone: "waiting",
      label: `${waiting} ${waiting === 1 ? "card waits" : "cards wait"} for you`,
    };
  return { tone: "ready", label: "Ready" };
}
