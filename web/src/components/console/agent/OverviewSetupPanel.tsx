"use client";

import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { readAgentThreadAction } from "@/app/(console)/project/[projectId]/agent/actions";
import { askOverviewAction } from "@/app/(console)/project/[projectId]/agent/overview-actions";
import {
  loadOverviewHistory,
  undoOverviewLayout,
} from "@/app/(console)/project/[projectId]/overview-actions";
import { AGENT_LAYOUT_CLIENT } from "@/lib/agents/overview/source";
import { agentRecap } from "@/lib/views/home/agent-recap";
import { type DoneNote, doneNote } from "@/lib/views/home/done-note";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { RECENT_LIMIT, type RecentWorkRow } from "@/lib/views/home/recent-work";
import { useAgentAsks } from "./AgentAsks";
import { AgentDoneLine } from "./AgentDoneLine";
import { AgentRecap } from "./AgentRecap";
import { NeedsYouCards } from "./NeedsYouCards";
import { RecentWork } from "./OverviewBriefing";

/**
 * The Overview's agent as a setup, not a chat (`overviewSetup`): a recap and the cards. The
 * page has no text box: the member talks to the agent in the HUD (the floating agent, Cmd+E),
 * whose asks on this page know the cards in view and come back as cards, new ones or new
 * versions of these. Edit on a card writes in the card itself: it shimmers while the agent makes
 * its next version, which then takes its place (when it cannot, its answer why comes first).
 * Accept applies the card as the member read it, and what it touched lights up in the side
 * column.
 */

/** How often a card's next version is looked for while the agent makes it. */
const REVISE_POLL_MS = 1_500;

export function OverviewSetupPanel({
  initial,
  notice,
  recent = [],
}: {
  /** The cards the server read, shown until the page reads them itself. */
  initial: NeedsYouCard[];
  /** What the agent's cards came to lately, under the stack. */
  recent?: readonly RecentWorkRow[];
  /** The agent's limit state, when a cap warns or refused. */
  notice?: ReactNode;
}) {
  const asks = useAgentAsks();
  const setSetup = asks?.setOverviewSetup;
  useEffect(() => {
    if (!setSetup) return;
    setSetup(true);
    return () => setSetup(false);
  }, [setSetup]);

  const revisions = useRevisions(asks?.projectId ?? "", asks?.refresh);
  // What the last Accept or Ok came to, and how many cards were finished on this visit.
  const [note, setNote] = useState<DoneNote | null>(null);
  const [doneHere, setDoneHere] = useState(0);
  const closeNote = useCallback(() => setNote(null), []);
  const act = asks?.act;
  const actAndSay = useCallback<NonNullable<typeof act>>(
    async (cardId, input) => {
      if (!act) return { ok: false, error: "The agent is not here." };
      const result = await act(cardId, input);
      const said = result.ok ? doneNote(result.card) : null;
      if (said) {
        setNote(said);
        if (said.kind !== "applying") setDoneHere((count) => count + 1);
      }
      return result;
    },
    [act],
  );
  useAgentLayoutChanges(asks?.projectId ?? "", asks?.state.asks.length ?? 0);

  if (!asks) return null;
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
  // What waits, what the agent works on now (asks and next versions), and what it finished.
  const recap = (
    <AgentRecap
      parts={agentRecap({
        waiting: cards.length,
        working: asks.state.asks.length + Object.keys(revisions.working).length,
        done: recent.length + doneHere,
        doneCapped: recent.length >= RECENT_LIMIT,
      })}
    />
  );

  return (
    <section
      aria-label="The project agent"
      className="flex w-full flex-1 flex-col"
      data-overview-agent
      data-overview-setup
    >
      {notice ? <div className="mb-4">{notice}</div> : null}
      {cards.length === 0 ? <div className="mb-2">{recap}</div> : null}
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
          onAct={actAndSay}
          onDismiss={asks.dismiss}
          linkedId={null}
          dismissErrors={asks.dismissErrors}
          title="Waiting for you"
          leading={recap}
          revisionFor={(card) => ({
            revising: card.id in revisions.working,
            replaced: revisions.replaced.includes(card.id),
            onRevise: (text) => void revisions.revise(card, text),
          })}
          emptyDescription="When the agent finds something for you to decide, it lands here. Ask it anything with Ask the agent, at the bottom of the page."
        />
      </div>
      <RecentWork rows={recent} className="mb-8" />
    </section>
  );
}

/**
 * The cards whose next version the agent makes now (card id → its run's thread), the next
 * versions made on this visit, and the one to show first. A run that ends without a next version
 * says why in a toast; its answer card, if any, is in the stack.
 */
function useRevisions(projectId: string, refresh: (() => Promise<NeedsYouCard[]>) | undefined) {
  const [working, setWorking] = useState<Record<string, string>>({});
  const [replaced, setReplaced] = useState<string[]>([]);
  const [pinned, setPinned] = useState<string | null>(null);
  const now = useRef(working);
  now.current = working;

  const revise = useCallback(
    async (card: NeedsYouCard, text: string) => {
      const asked = await askOverviewAction({ projectId, text, replace: card.id }).catch(() => ({
        ok: false as const,
        error: "Could not reach the server. Try again.",
      }));
      if (!asked.ok) {
        toast({ tone: "danger", title: "Could not change the card", description: asked.error });
        return;
      }
      setWorking((map) => ({ ...map, [card.id]: asked.threadId }));
    },
    [projectId],
  );

  const busy = Object.keys(working).length > 0;
  useEffect(() => {
    if (!busy || !refresh) return;
    const check = async () => {
      for (const [cardId, threadId] of Object.entries(now.current)) {
        const read = await readAgentThreadAction({ projectId, threadId }).catch(() => null);
        if (!read?.ok || read.thread.open) continue;
        const listed = await refresh().catch(() => [] as NeedsYouCard[]);
        const next = listed.find((card) =>
          card.links.some(
            (link) =>
              link.kind === "supersedes" && link.fromCardId === card.id && link.toCardId === cardId,
          ),
        );
        setWorking(({ [cardId]: _done, ...rest }) => rest);
        // No next version: the agent's answer, why it could not, comes first instead.
        const answer = listed.find((card) => card.threadId === threadId);
        if (next) {
          setReplaced((ids) => [...ids, next.id]);
          setPinned(next.id);
        } else if (answer) {
          setPinned(answer.id);
        } else {
          toast({
            tone: "danger",
            title: "The card did not change",
            description: read.thread.lastError ?? "The agent ended without an answer. Try again.",
          });
        }
      }
    };
    const timer = window.setInterval(() => void check(), REVISE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [busy, projectId, refresh]);

  return { working, replaced, pinned, revise };
}

/**
 * An ask may rearrange the member's own Overview (`lib/agents/overview/layout.ts`). When one ends,
 * the changes the agent made since the page read the history are shown with Undo, which takes
 * them all back, and the page reads its layout again.
 */
function useAgentLayoutChanges(projectId: string, working: number) {
  const router = useRouter();
  // The newest entry of the history the page knows; null until it is read.
  const seen = useRef<number | null>(null);
  const before = useRef(working);

  const read = useCallback(async () => {
    if (!projectId) return null;
    const history = await loadOverviewHistory(projectId).catch(() => null);
    return history?.ok ? history : null;
  }, [projectId]);

  useEffect(() => {
    void read().then((history) => {
      seen.current = history?.entries[0]?.id ?? 0;
    });
  }, [read]);

  useEffect(() => {
    const ended = working < before.current;
    before.current = working;
    if (!ended || seen.current === null) return;
    const since = seen.current;
    void read().then((history) => {
      if (!history) return;
      seen.current = history.entries[0]?.id ?? since;
      const made = history.entries.filter(
        (entry) =>
          entry.id > since &&
          entry.kind === "change" &&
          entry.source.kind === "mcp" &&
          entry.source.client === AGENT_LAYOUT_CLIENT,
      );
      if (made.length === 0) return;
      router.refresh();
      toast({
        title: "The agent changed your Overview",
        description: made
          .map((entry) => entry.summary)
          .reverse()
          .join(" "),
        action: {
          label: "Undo",
          onClick: () => {
            void (async () => {
              let revision = history.snapshot.revision;
              for (const _ of made) {
                const undone = await undoOverviewLayout(projectId, revision);
                if (!undone.ok) {
                  toast({ tone: "danger", title: "Could not undo", description: undone.message });
                  break;
                }
                revision = undone.revision;
              }
              router.refresh();
            })();
          },
        },
      });
    });
  }, [working, read, router, projectId]);
}
