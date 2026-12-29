"use client";

import { Button } from "@ratel/design-system/button";
import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useRef, useState, useTransition } from "react";
import {
  loadOverviewHistory,
  undoOverviewLayout,
} from "@/app/(console)/project/[projectId]/overview-actions";
import { settleOnboardingTourAction } from "@/app/(console)/tour-actions";
import { SetupStateContext, useSetupState } from "@/components/console/onboarding/setup/hold";
import type { SetupNode } from "@/components/console/onboarding/setup/SetupNodes";
import { SetupProgress } from "@/components/console/onboarding/setup/SetupProgress";
import { withSetup } from "@/lib/agents/cards/list";
import { RECENT_LIMIT, type RecentWorkRow } from "@/lib/agents/cards/recent-work";
import { AGENT_LAYOUT_CLIENT } from "@/lib/agents/overview/source";
import { pileWords } from "@/lib/views/home/agent-recap";
import { type DoneNote, doneNote } from "@/lib/views/home/done-note";
import { countedCards, type NeedsYouCard } from "@/lib/views/home/needs-you";
import type { LayoutHistoryEntry } from "@/lib/views/overview-layout/actions";
import { type OverviewLayout, touchedItems } from "@/lib/views/overview-layout/domain/layout";
import { type AgentAsks, useAgentAsks } from "./AgentAsks";
import { AgentDoneLine } from "./AgentDoneLine";
import { AllQuiet } from "./AllQuiet";
import { NeedsYouCards } from "./NeedsYouCards";
import { RecentWork } from "./OverviewBriefing";
import { AskAgentButton } from "./PileHeader";

/** While the agent works, how often the page looks for its changes of the layout. */
const LIVE_POLL_MS = 2_000;
/** How long a widget the agent touched shows it. */
const TOUCHED_MS = 2_600;

/**
 * The Overview's agent as a setup, not a chat: the cards under a row that counts them. The
 * page has no text box: the member talks to the agent in the HUD (the floating agent, Cmd+E),
 * whose asks on this page know the cards in view and come back as cards, new ones or new
 * versions of these. Reply on a card opens the HUD on it, and the HUD's box takes the reply: the
 * card shimmers while the agent makes its next version, which then takes its place (when it
 * cannot, its answer why comes first; `useCardRevisions`).
 * Accept applies the card as the member read it, and what it touched lights up in the side
 * column.
 */

export function OverviewSetupPanel({
  projectId,
  initial,
  setup = [],
  setupOver = false,
  setupCompleted = false,
  unread = false,
  notice,
  recent = [],
}: {
  projectId: string;
  /** The cards the server read, shown until the page reads them itself. */
  initial: NeedsYouCard[];
  /**
   * The cards of the setup that the page drew (`setupNodes`), by the ids they have in `initial`:
   * the one in front, and the ones out of the count.
   */
  setup?: readonly SetupNode[];
  /** The setup of the project is over: no card of it is left to come. */
  setupOver?: boolean;
  /** This load of the page is the one that found the setup complete. */
  setupCompleted?: boolean;
  /** The setup could not be read: the page cannot say that nothing waits. */
  unread?: boolean;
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

  // The setup is what the page read: its cards and what they draw always come together. A card that
  // holds the page stays as it was read, until the person goes on.
  const state = useSetupState();
  const { hold } = state;
  const kept = useRef({ initial, setup });
  if (!hold) kept.current = { initial, setup };
  const page = kept.current;
  const nodes = new Map(page.setup.map((node) => [node.id, node]));
  const own = page.initial.filter((card) => nodes.has(card.id) && !asks?.away.includes(card.id));
  useSetupChanges(own, asks, { held: hold !== null, over: setupOver });
  useEffect(() => {
    if (setupCompleted) void settleOnboardingTourAction().catch(() => undefined);
  }, [setupCompleted]);
  const drawn = (card: NeedsYouCard) => nodes.get(card.id) ?? null;

  if (!asks) {
    // The agent's state comes after the page. A card of the setup does not wait for it.
    const [first] = own;
    if (!first?.setup?.progress || initial[0]?.id !== first.id) return null;
    return (
      <section
        aria-label="The project agent"
        className="flex w-full flex-1 flex-col"
        data-overview-agent
        data-overview-setup
      >
        {notice ? <div className="mb-4">{notice}</div> : null}
        {/* The place of the done line below, so the card stays the same one when the agent's state comes. */}
        {null}
        <div className="mb-6">
          <SetupStateContext.Provider value={state}>
            <NeedsYouCards
              key="stack"
              projectId={projectId}
              cards={[first]}
              title={GETTING_STARTED}
              notes={<SetupProgress progress={first.setup.progress} />}
              live
              actions={<AskAgentButton onClick={() => {}} />}
              ownCard={drawn}
            />
          </SetupStateContext.Provider>
        </div>
        <RecentWork rows={recent} className="mb-8" />
      </section>
    );
  }
  const revisions = asks.revisions;
  const read = asks.loaded
    ? asks.waiting
    : initial.filter((card) => card.actions.length > 0 && !asks.away.includes(card.id));
  // An offer that the page did not draw is a card of the list.
  const listed = withSetup(
    read.filter((card) => !card.setup),
    [...own, ...read.filter((card) => card.setup && !card.setup.progress && !nodes.has(card.id))],
  );
  // A card's next version comes to the top, where the card it replaces was; so does an answer.
  const top = revisions.pinned ?? asks.state.arrived;
  const cards = top
    ? [...listed.filter((card) => card.id === top), ...listed.filter((card) => card.id !== top)]
    : listed;
  const inFront = cards.find((card) => card.id === asks.pileFront) ?? cards[0];
  const progress = inFront?.setup?.progress;
  const counted = countedCards(cards).length;
  // What waits, what the agent works on now (asks and next versions), and what it finished.
  const words = pileWords({
    waiting: counted,
    cards: cards.length,
    working: asks.state.asks.length + Object.keys(revisions.working).length,
    done: recent.length + doneHere,
    doneCapped: recent.length >= RECENT_LIMIT,
  });
  const notes = progress ? (
    <SetupProgress progress={progress} complete={hold === "complete"} />
  ) : words.notes.length > 0 ? (
    words.notes.map((text) => <span key={text}>{text}</span>)
  ) : undefined;
  // The way to the agent: the HUD, as Cmd+E opens it.
  const ask = (
    <AskAgentButton
      onClick={() => {
        if (asks.state.view === "closed") {
          asks.dispatch({ type: "click", cards: asks.waiting.length });
        }
        focusHudBox();
      }}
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
      {note ? (
        <div className="mb-3">
          <AgentDoneLine key={note.title + note.word} note={note} onClose={closeNote} />
        </div>
      ) : null}
      {/* With no card the stack says that all is quiet: an empty space reads as a page that did not load. */}
      {/* The tour's Needs you step lights up the cards, only while some wait (`tour-steps.ts`). */}
      <div className="mb-6" data-tour={counted > 0 ? "needs-you" : undefined}>
        <SetupStateContext.Provider value={state}>
          <NeedsYouCards
            // A card that arrives, or a card's next version, opens the stack again at the top.
            key={revisions.pinned ?? asks.state.arrived ?? "stack"}
            projectId={projectId}
            cards={cards}
            front={asks?.pileFront}
            onFront={asks?.setPileFront}
            onAct={actAndSay}
            onDismiss={asks.dismiss}
            linkedId={null}
            dismissErrors={asks.dismissErrors}
            title={progress ? GETTING_STARTED : words.title}
            live={progress ? true : undefined}
            ownCard={drawn}
            notes={notes}
            actions={ask}
            empty={unread ? <SetupUnread /> : <AllQuiet>{ask}</AllQuiet>}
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
          />
        </SetupStateContext.Provider>
      </div>
      <RecentWork rows={recent} className="mb-8" />
    </section>
  );
}

/** In the place of "All quiet" when the setup could not be read: it may still ask for the person. */
function SetupUnread() {
  const router = useRouter();
  const [reading, startRead] = useTransition();
  return (
    <div role="alert" className="surface-split flex items-center gap-4 px-5 py-4">
      <p className="min-w-0 flex-1 text-ui text-pretty text-fg-muted">
        The setup of this project could not be read.
      </p>
      <Button
        size="sm"
        className="rounded-full"
        loading={reading}
        onClick={() => startRead(() => router.refresh())}
      >
        Try again
      </Button>
    </div>
  );
}

/** The title of the row over a card of the setup. */
const GETTING_STARTED = "Getting started";

/**
 * Keeps the page's setup with the member's list, which is read again every half a minute: a step
 * done elsewhere (by an agent over MCP, in another tab) brings the next card with no reload, but
 * for a card that holds the page (`SetupHold`). The focus follows the card in front.
 */
function useSetupChanges(
  own: readonly NeedsYouCard[],
  asks: AgentAsks | null,
  { held, over }: { held: boolean; over: boolean },
) {
  const router = useRouter();
  const asked = useRef<string | null>(null);
  const mine = stepsOf(own);
  const theirs = asks?.loaded ? stepsOf(asks.waiting) : mine;
  useEffect(() => {
    if (theirs === mine) {
      asked.current = null;
      return;
    }
    if (asked.current === theirs || held) return;
    asked.current = theirs;
    router.refresh();
  }, [theirs, mine, held, router]);
  const shown = useRef(mine);
  useEffect(() => {
    if (shown.current === mine) return;
    shown.current = mine;
    // The person who sees the setup end knows their way: the tour does not open on the next load.
    if (!mine && over) void settleOnboardingTourAction().catch(() => undefined);
    // The button that was pressed is gone with its card: the next card takes the focus.
    if (document.activeElement && document.activeElement !== document.body) return;
    const card =
      document.querySelector<HTMLElement>("[data-top] [data-setup-card]") ??
      document.querySelector<HTMLElement>("[data-card-stack-heading]");
    card?.focus({ preventScroll: true });
  }, [mine, over]);
}

/** The setup as one value: which card is in front, and how many there are. */
const stepsOf = (cards: readonly NeedsYouCard[]) =>
  cards
    .flatMap(({ id, setup }) =>
      setup?.progress ? [`${id}:${setup.progress.index}/${setup.progress.total}`] : [],
    )
    .join();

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
