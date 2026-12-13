"use client";

import { Button } from "@ratel/design-system/button";
import { Kbd } from "@ratel/design-system/kbd";
import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
  loadOverviewHistory,
  undoOverviewLayout,
} from "@/app/(console)/project/[projectId]/overview-actions";
import { CardsTop } from "@/components/console/home/focused/CardsTop";
import { RECENT_LIMIT, type RecentWorkRow } from "@/lib/agents/cards/recent-work";
import { AGENT_LAYOUT_CLIENT } from "@/lib/agents/overview/source";
import { agentRecap } from "@/lib/views/home/agent-recap";
import type { CycleNumbers } from "@/lib/views/home/cards-top";
import { type DoneNote, doneNote } from "@/lib/views/home/done-note";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import type { LayoutHistoryEntry } from "@/lib/views/overview-layout/actions";
import { type OverviewLayout, touchedItems } from "@/lib/views/overview-layout/domain/layout";
import { useAgentAsks } from "./AgentAsks";
import { useModKey } from "./AgentComposer";
import { AgentDoneLine } from "./AgentDoneLine";
import { AgentRecap } from "./AgentRecap";
import { NeedsYouCards } from "./NeedsYouCards";
import { RecentWork } from "./OverviewBriefing";

/** While the agent works, how often the page looks for its changes of the layout. */
const LIVE_POLL_MS = 2_000;
/** How long a widget the agent touched shows it. */
const TOUCHED_MS = 2_600;

/**
 * The Overview's agent as a setup, not a chat (`overviewSetup`): a recap and the cards. The
 * page has no text box: the member talks to the agent in the HUD (the floating agent, Cmd+E),
 * whose asks on this page know the cards in view and come back as cards, new ones or new
 * versions of these. Reply on a card opens the HUD on it, and the HUD's box takes the reply: the
 * card shimmers while the agent makes its next version, which then takes its place (when it
 * cannot, its answer why comes first; `useCardRevisions`).
 * Accept applies the card as the member read it, and what it touched lights up in the side
 * column.
 */

export function OverviewSetupPanel({
  initial,
  notice,
  recent = [],
  top,
}: {
  /** The cards the server read, shown until the page reads them itself. */
  initial: NeedsYouCard[];
  /**
   * `consoleRevamp` (FCI-42): the headline and the cycle row over the stack, in place of the
   * recap line. The cards that wait are counted here, live.
   */
  top?: { window: number } & Omit<CycleNumbers, "waiting">;
  /** What the agent's cards came to lately, under the stack. */
  recent?: readonly RecentWorkRow[];
  /** The agent's limit state, when a cap warns or refused. */
  notice?: ReactNode;
}) {
  const asks = useAgentAsks();
  const modKey = useModKey();
  const setSetup = asks?.setOverviewSetup;
  useEffect(() => {
    if (!setSetup) return;
    setSetup(true);
    return () => setSetup(false);
  }, [setSetup]);

  // What the last Accept or Ok came to, and how many cards were finished on this visit.
  const [note, setNote] = useState<DoneNote | null>(null);
  const [doneHere, setDoneHere] = useState(0);
  const closeNote = useCallback(() => setNote(null), []);
  const act = asks?.act;
  const actAndSay = useCallback<NonNullable<typeof act>>(
    async (cardId, input) => {
      if (!act) return { ok: false, error: "The agent is not here." };
      // The done line over the cards says what it came to: no toast as well.
      const result = await act(cardId, input, { quiet: true });
      const said = result.ok ? doneNote(result.card) : null;
      if (said) {
        setNote(said);
        if (said.kind !== "applying") setDoneHere((count) => count + 1);
      }
      return result;
    },
    [act],
  );
  // Any work of the agent may change the layout: a question, a reply, or a chat in the HUD.
  useAgentLayoutChanges(
    asks?.projectId ?? "",
    (asks?.state.asks.length ?? 0) > 0 || asks?.state.session?.working === true,
  );

  if (!asks) return null;
  const revisions = asks.revisions;
  const listed = asks.loaded
    ? asks.waiting
    : initial.filter((card) => card.actions.length > 0 && !asks.away.includes(card.id));
  // A card's next version comes to the top, where the card it replaces was.
  const cards = revisions.pinned
    ? [
        ...listed.filter((card) => card.id === revisions.pinned),
        ...listed.filter((card) => card.id !== revisions.pinned),
      ]
    : listed;
  // The way to the agent: the HUD, as Cmd+E opens it.
  const askButton = (
    <Button
      variant={top ? "secondary" : "ghost"}
      size="sm"
      className={top ? "gap-1.5" : "-ml-2 h-7 gap-1.5 rounded-full px-2 text-fg-muted"}
      onClick={() => {
        if (asks.state.view === "closed") {
          asks.dispatch({ type: "click", cards: asks.waiting.length });
        }
        focusHudBox();
      }}
    >
      Ask the agent
      <Kbd className={modKey ? undefined : "invisible"}>{modKey ?? "⌘"}E</Kbd>
    </Button>
  );
  // What waits, what the agent works on now (asks and next versions), and what it finished.
  // With `consoleRevamp` the headline and the cycle row say it instead (`CardsTop`).
  const recap = top ? null : (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
      <AgentRecap
        parts={agentRecap({
          waiting: cards.length,
          working: asks.state.asks.length + Object.keys(revisions.working).length,
          done: recent.length + doneHere,
          doneCapped: recent.length >= RECENT_LIMIT,
        })}
      />
      {askButton}
    </div>
  );

  return (
    <section
      aria-label="The project agent"
      className="flex w-full flex-1 flex-col"
      data-overview-agent
      data-overview-setup
    >
      {notice ? <div className="mb-4">{notice}</div> : null}
      {top ? (
        <CardsTop
          className="mb-6"
          window={top.window}
          cycle={{
            runsRead: top.runsRead,
            problemsFound: top.problemsFound,
            waiting: cards.length,
            // The cards finished on this visit count at once.
            shipped: top.shipped === null ? null : top.shipped + doneHere,
          }}
          ask={askButton}
        />
      ) : null}
      {recap && cards.length === 0 ? <div className="mb-2">{recap}</div> : null}
      {note ? (
        <div className="mb-3">
          <AgentDoneLine key={note.title + note.word} note={note} onClose={closeNote} />
        </div>
      ) : null}
      {/* With no card the stack says so: an empty space here reads as a page that did not load. */}
      <div className="mb-6">
        <NeedsYouCards
          // A card that arrives, or a card's next version, opens the stack again at the top.
          key={revisions.pinned ?? asks.state.arrived ?? "stack"}
          projectId={asks.projectId}
          cards={cards}
          front={asks?.pileFront}
          onFront={asks?.setPileFront}
          onAct={actAndSay}
          onDismiss={asks.dismiss}
          linkedId={null}
          dismissErrors={asks.dismissErrors}
          title="Waiting for you"
          leading={recap ?? undefined}
          // Reply opens the HUD on this card: its box takes the reply, and the agent makes the
          // card's next version.
          onReply={(card) => {
            asks.linkReply(card);
            if (asks.state.view === "closed") {
              asks.dispatch({ type: "click", cards: asks.waiting.length });
            }
            focusHudBox();
          }}
          revisionFor={(card) => ({
            revising: card.id in revisions.working,
            replaced: revisions.replaced.includes(card.id),
          })}
          emptyDescription="When the agent finds something for you to decide, it lands here. Ask it anything with Ask the agent, at the bottom of the page."
        />
      </div>
      <RecentWork rows={recent} className="mb-8" />
    </section>
  );
}

/**
 * An ask or a chat may rearrange the member's own Overview (`lib/agents/overview/layout.ts`).
 * While the agent works, the page reads the layout's history every few seconds: a change of the
 * agent's shows at once, and the widgets it touched light up (`flashWidgets`). When the work
 * ends, its changes are said with Undo, which takes them all back.
 */
function useAgentLayoutChanges(projectId: string, active: boolean) {
  const router = useRouter();
  // The newest entry of the history the page knows, and the layout it shows; null until read.
  const seen = useRef<number | null>(null);
  const shown = useRef<OverviewLayout | null>(null);
  // The agent's changes of this work, oldest first, and the revision the latest read found.
  const made = useRef<LayoutHistoryEntry[]>([]);
  const revision = useRef<string | null>(null);

  const read = useCallback(async () => {
    if (!projectId) return null;
    const history = await loadOverviewHistory(projectId).catch(() => null);
    return history?.ok ? history : null;
  }, [projectId]);

  useEffect(() => {
    void read().then((history) => {
      seen.current = history?.entries[0]?.id ?? 0;
      shown.current = history?.snapshot.layout ?? null;
    });
  }, [read]);

  // One read at a time: two at once would find the same entries, and Undo would undo them twice.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pullOnce = useCallback(async () => {
    if (seen.current === null) return;
    const since = seen.current;
    const history = await read();
    if (!history) return;
    seen.current = history.entries[0]?.id ?? since;
    revision.current = history.snapshot.revision;
    const before = shown.current;
    shown.current = history.snapshot.layout;
    const fresh = history.entries.filter(
      (entry) =>
        entry.id > since &&
        entry.kind === "change" &&
        entry.source.kind === "mcp" &&
        entry.source.client === AGENT_LAYOUT_CLIENT,
    );
    const known = new Set(made.current.map((entry) => entry.id));
    const added = fresh.filter((entry) => !known.has(entry.id)).reverse();
    if (added.length === 0) return;
    made.current = [...made.current, ...added];
    router.refresh();
    if (before) flashWidgets(touchedItems(before, history.snapshot.layout));
  }, [read, router]);
  const pull = useCallback(() => {
    queue.current = queue.current.then(pullOnce, pullOnce);
    return queue.current;
  }, [pullOnce]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => void pull(), LIVE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [active, pull]);

  const was = useRef(active);
  useEffect(() => {
    const ended = was.current && !active;
    was.current = active;
    if (!ended) return;
    void pull().then(() => {
      const all = made.current;
      made.current = [];
      if (all.length === 0) return;
      toast({
        source: "agent",
        title: "The agent changed your Overview",
        description: all.map((entry) => entry.summary).join(" "),
        action: {
          label: "Undo",
          onClick: () => {
            void (async () => {
              let at = revision.current ?? "";
              for (const _ of all) {
                const undone = await undoOverviewLayout(projectId, at);
                if (!undone.ok) {
                  toast({
                    tone: "danger",
                    source: "agent",
                    title: "Could not undo",
                    description: undone.message,
                  });
                  break;
                }
                at = undone.revision;
              }
              router.refresh();
            })();
          },
        },
      });
    });
  }, [active, pull, router, projectId]);
}

/** The widgets the agent just moved, sized or added: a ring and a word, once the page shows them. */
function flashWidgets(ids: readonly string[]) {
  if (ids.length === 0) return;
  // The refreshed layout takes a moment to draw.
  window.setTimeout(() => {
    const cells = ids.flatMap((id) => {
      const cell = document.querySelector<HTMLElement>(`[data-grid-card="${CSS.escape(id)}"]`);
      return cell ? [cell] : [];
    });
    cells[0]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    for (const cell of cells) {
      delete cell.dataset.agentTouched;
      void cell.offsetWidth;
      cell.dataset.agentTouched = "";
      window.setTimeout(() => delete cell.dataset.agentTouched, TOUCHED_MS);
    }
  }, 450);
}

/** The HUD's box takes the focus once it shows. */
function focusHudBox() {
  let tries = 0;
  const focus = () => {
    const box = document.querySelector<HTMLTextAreaElement>("[data-floating-agent] textarea");
    if (box) box.focus();
    else if (++tries < 10) requestAnimationFrame(focus);
  };
  requestAnimationFrame(focus);
}
