"use client";

import { Badge } from "@ratel/design-system/badge";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Kbd } from "@ratel/design-system/kbd";
import { Spinner } from "@ratel/design-system/spinner";
import { Sparkles } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { pageIdentity } from "@/lib/agents/page/context";
import { agentHref } from "@/lib/agents/paths";
import { pageExamples } from "@/lib/views/agent-chat/examples";
import { askStatus, isToggleKey, ownsShortcut, pillPhase } from "@/lib/views/agent-widget/machine";
import { type SessionThread, useAgentAsks } from "./AgentAsks";
import { AgentComposer, useIsMac } from "./AgentComposer";
import { AgentSmallChat } from "./AgentSmallChat";
import { NeedsYouCards } from "./NeedsYouCards";

/**
 * The floating agent (plan decision floating-agent): a small pill at the bottom of each project
 * page. Cmd+E (Ctrl+E outside macOS) opens the waiting cards as a compact stack, a second press
 * the compact composer (the stack also has an "Ask the agent" button for it). Enter works with the
 * member here: the composer closes, the route stays, the agent works on this page, and the small
 * chat opens at once with its steps and its answer. Cmd+Enter asks in the background: the pill shows
 * the run's latest step, and the answer arrives as a private card on top of the stack. Escape or
 * a click outside closes what is open. On the Overview the pill fades out while the page's own
 * composer is on screen, and Cmd+E goes to that composer. The state is `AgentAsks`'s.
 */
export function FloatingAgent() {
  const mac = useIsMac();
  const pathname = usePathname();
  const asks = useAgentAsks();
  const root = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLButtonElement>(null);
  const view = asks?.state.view ?? "closed";
  const count = asks?.waiting.length ?? 0;
  // An interactive session shows on the Overview too: its answer is in the small chat.
  const hidden = asks?.overviewComposer === true && !asks.state.session;
  const dispatch = asks?.dispatch;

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
        if (hidden) {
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
  }, [mac, count, view, hidden, dispatch]);

  // A click outside closes what is open, as a popover does. A dialog of the page keeps its clicks.
  useEffect(() => {
    if (view === "closed") return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (!target || root.current?.contains(target)) return;
      if ((target as HTMLElement).closest?.('[role="dialog"], [role="alertdialog"], [role="menu"]'))
        return;
      dispatch?.({ type: "escape" });
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [view, dispatch]);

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
  const modKey = mac ? "⌘" : "Ctrl+";
  const latest = state.asks.at(-1);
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
          className="pointer-events-auto flex w-full max-w-xl flex-col gap-1"
        >
          <NeedsYouCards
            key={state.arrived ?? "stack"}
            projectId={projectId}
            cards={waiting}
            onAct={asks.act}
            size="compact"
          />
          <button
            type="button"
            onClick={() => asks.dispatch({ type: "toggle", cards: waiting.length })}
            className="surface-glass flex items-center gap-2 self-center rounded-full px-3 py-1 text-xs text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
          >
            <Sparkles aria-hidden className="size-3.5" /> Ask the agent
            <Kbd>{modKey}E</Kbd>
          </button>
        </section>
      ) : null}
      {state.view === "composer" ? (
        <section aria-label="Ask the agent" className="pointer-events-auto w-full max-w-xl">
          <AgentComposer
            size="compact"
            autoFocus
            empty={false}
            examples={pageExamples(pageIdentity(pathname, projectId)?.id ?? null)}
            placeholder="Ask, or tell it what to do on this page…"
            sending={sending}
            error={error}
            onSend={(text) => asks.ask(text, "background")}
            onSendHere={(text) => asks.ask(text, "interactive")}
            hint={{ send: "ask in the background", here: "work with me here" }}
            className="surface-glass p-2"
          />
        </section>
      ) : null}
      {state.view === "chat" && state.session ? (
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
        />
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
        onClick={() => asks.dispatch({ type: "click", cards: waiting.length })}
        aria-expanded={state.view !== "closed"}
        aria-label={pillLabel(phase, waiting.length, state.asks.length)}
        className="surface-glass pointer-events-auto flex h-9 max-w-md items-center gap-2 rounded-full px-3 text-ui text-fg outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        {phase === "working" ? (
          <>
            <Spinner />
            <span className="truncate" aria-live="polite">
              {state.session?.working
                ? sessionStatus(asks.session)
                : (latest?.status ?? "Starting…")}
            </span>
            {state.asks.length > 1 ? <Badge>{state.asks.length}</Badge> : null}
          </>
        ) : (
          <>
            <Sparkles
              aria-hidden
              className={cn("size-4", phase === "cards" ? "text-accent-mark" : "text-fg-subtle")}
            />
            <span>{state.session ? "Ask the agent · open the chat" : "Ask the agent"}</span>
            {phase === "cards" ? <Badge tone="accent">{waiting.length}</Badge> : null}
            <Kbd>{modKey}E</Kbd>
          </>
        )}
      </button>
    </div>
  );
}

/** The interactive run's latest step, or that it waits for the member's approval. */
function sessionStatus(session: SessionThread | null): string {
  if (!session) return "Starting…";
  if (session.approvals.some((approval) => approval.status === "pending")) {
    return "Waits for your approval";
  }
  return askStatus(session.messages);
}

function pillLabel(phase: string, cards: number, asks: number): string {
  if (phase === "working")
    return `The agent works on ${asks === 1 ? "your question" : `${asks} questions`}. Show the work.`;
  if (phase === "cards")
    return `Ask the agent. ${cards} ${cards === 1 ? "card waits" : "cards wait"}.`;
  return "Ask the agent";
}
