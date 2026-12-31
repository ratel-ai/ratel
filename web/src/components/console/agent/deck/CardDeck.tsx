"use client";

import "@ratel/design-system/deck-card.css";
import "./deck.css";
import type { Paper } from "@ratel/design-system/paper";
import {
  Fragment,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { pileWords } from "@/lib/views/home/agent-recap";
import { cardPaper } from "@/lib/views/home/card-paper";
import { PILE_SHOWN, type Point, SPREAD_MOST, seatOf } from "@/lib/views/home/deck/places";
import { doneNote, sealWord } from "@/lib/views/home/done-note";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { SetupSeatProvider } from "../../onboarding/setup/seat";
import { AgentCard, type CardActInput, type CardDismissAction } from "../AgentCard";
import type { NeedsYouCardsProps } from "../NeedsYouCards";
import { focusAfterRemoval, HEADING, usePile } from "../pile";
import { DeckHeader } from "./DeckHeader";
import { DeckSeat } from "./DeckSeat";
import { makeGrain } from "./grain";
import { drawSeal } from "./seal";
import { DeckTable, type Move } from "./table";

/**
 * The agent's cards on the Overview as a deck (the look `deck`): a tall card at the left with the
 * others under it, each a little turned, and the evidence of the front card on the page beside it.
 * The front card gives its light to the page. Where the page is narrow the evidence goes under the
 * card. `AgentCard` has all that a card does; here is where each one lies (`DeckSeat`) and what a
 * movement means.
 *
 * The place of each card at rest comes from CSS alone (`deck.css`), so the server draws the last
 * state. `DeckTable` moves the cards from one state to the next: it writes to their style, and never
 * to the state of this component.
 */

/** How long the seal stays on the card before the card leaves, in ms. */
const READ_SEAL = 470;
/**
 * In the spread, the data of this many cards is read at a time, and only once the cards lie still: a
 * picture takes a moment to draw, and a card in movement would stop for it. In ms.
 */
const READS = { most: 2, after: 600 };

export function CardDeck({
  projectId,
  cards,
  onAct,
  onDismiss,
  onReply,
  onSetup,
  linkedId,
  dismissErrors,
  title,
  notes,
  actions,
  done,
  footer,
  revisionFor,
  front,
  onFront,
  ownCard,
  onLeaving,
}: NeedsYouCardsProps) {
  const { at, open, count, waiting, go } = usePile(cards, { front, onFront });
  const headingId = useId();
  const deck = useRef<HTMLElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const table = useRef<DeckTable | null>(null);
  /** What the next change of the order looks like. */
  const move = useRef<Move | null>(null);
  const [spread, setSpread] = useState(false);
  /** All the cards of the spread are drawn, under the pile, before a person asks for it. */
  const [near, setNear] = useState(false);
  /** The card of the spread that stands up. */
  const [up, setUp] = useState<number | null>(null);
  const [turned, setTurned] = useState<string | null>(null);
  /** The cards that have their back: it stays, because the card shows it on its way back too. */
  const [backed, setBacked] = useState<readonly string[]>([]);
  /** The cards that left the front and still fly: they stay drawn until they lie still. */
  const [aloft, setAloft] = useState<readonly string[]>([]);
  /** The cards with a decision on its way: they stay while the list lets them go. */
  const [kept, setKept] = useState<readonly NeedsYouCard[]>([]);
  /** The kept card that lies on the pile until its seal is read: the evidence and the light are its. */
  const [deciding, setDeciding] = useState<string | null>(null);
  const [read, setRead] = useState<readonly string[]>([]);
  // The evidence of the last front card goes out while the new one comes.
  const openId = open?.id ?? null;
  const staged = deciding ?? openId;
  const [stages, setStages] = useState({
    front: staged,
    last: null as string | null,
    moved: false,
  });
  if (stages.front !== staged) setStages({ front: staged, last: stages.front, moved: true });

  const order = Array.from(
    { length: count },
    (_, depth) => (cards[(at + depth) % count] as NeedsYouCard).id,
  );
  const own = open ? ownCard?.(open) : null;
  const wide = spread && !own;
  const shown = order.slice(0, wide || near ? SPREAD_MOST : PILE_SHOWN);
  const waits = useRef<readonly string[]>([]);
  waits.current = kept.map(({ id }) => id);
  const listed = useRef(order);
  listed.current = order;

  /** The focus goes with a change: from the card that had it to the one that comes to the front. */
  const takeFocus = () => {
    const pressed = document.activeElement?.closest("[data-seat]");
    if (!pressed || !deck.current?.contains(pressed)) return;
    requestAnimationFrame(() => {
      const card = deck.current?.querySelector<HTMLElement>("[data-front] [data-card]");
      card?.focus({ preventScroll: true });
    });
  };
  /** The person goes on while a decision is on its way: that card is one of the pile again. */
  const goOn = () => {
    setTurned(null);
    setDeciding(null);
    setKept((now) => now.filter(({ id }) => id !== deciding));
  };
  const send = (side?: Point) => {
    if (count < 2 || !openId) return;
    takeFocus();
    goOn();
    setAloft((now) => [...now.filter((id) => id !== openId), openId]);
    move.current = { kind: "next", side };
    go(at + 1);
  };
  const show = (position: number) => {
    if (count === 0) return;
    takeFocus();
    setTurned(null);
    setSpread(false);
    if ((position + count) % count === at) return;
    goOn();
    move.current = { kind: spread ? "still" : "back" };
    go(position);
  };
  const sendNow = useRef(send);
  sendNow.current = send;

  useLayoutEffect(() => {
    const element = surface.current;
    if (!element) return;
    makeGrain();
    const made = new DeckTable(element, {
      onSend: (side) => sendNow.current(side),
      onHold: setUp,
      onSettled: (id) => {
        setAloft((now) => (now.includes(id) ? now.filter((other) => other !== id) : now));
      },
    });
    table.current = made;
    return () => made.dispose();
  }, []);

  // A dismissed card that comes back with Undo comes to the front again.
  const dismissed = useRef(new Set<string>());
  const key = order.join();
  const drawn = [...shown, ...aloft, ...kept.map(({ id }) => id)].join();
  const last = useRef<readonly string[] | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` and `drawn` stand for the cards.
  useLayoutEffect(() => {
    const before = last.current;
    last.current = order;
    const back = before && order.find((id) => dismissed.current.has(id) && !before.includes(id));
    if (back) {
      dismissed.current.delete(back);
      if (back !== order[0]) {
        move.current = { kind: "drop" };
        // The next render has it in front, before the browser paints.
        const position = cards.findIndex(({ id }) => id === back);
        last.current = before;
        dismissed.current.add(back);
        if (position >= 0) return go(position);
      }
    }
    // A step of the setup takes its place under the one that leaves, which moves by itself.
    const isStep = open !== undefined && ownCard?.(open) != null;
    const isNew =
      before !== null && !isStep && order[0] !== undefined && !before.includes(order[0]);
    table.current?.sync(order, move.current ?? (isNew ? { kind: "drop" } : undefined));
    move.current = null;
  }, [key, drawn]);
  useLayoutEffect(() => {
    if (wide) table.current?.spread();
    else table.current?.gather();
    if (!wide) setUp(null);
  }, [wide]);
  useLayoutEffect(() => {
    if (!turned) return;
    const flip = table.current;
    flip?.turn(turned, true);
    return () => flip?.turn(turned, false);
  }, [turned]);
  const [isStill, setIsStill] = useState(false);
  useEffect(() => {
    if (!wide) return;
    const still = window.setTimeout(() => setIsStill(true), READS.after);
    return () => {
      window.clearTimeout(still);
      setIsStill(false);
    };
  }, [wide]);
  // One card is no spread.
  useEffect(() => {
    if (count < 2) setSpread(false);
  }, [count]);

  const isIdle = kept.length === 0;
  useEffect(() => {
    if (isIdle) onLeaving?.(false);
  }, [isIdle, onLeaving]);

  const adopt = useCallback(() => table.current?.adopt(), []);
  /** The seat of a setup card in front. */
  const seatInFront = useMemo(
    () => ({
      depth: 0,
      moved: stages.moved,
      onCover: (covered: boolean) => table.current?.cover(covered),
      onDraw: adopt,
    }),
    [stages.moved, adopt],
  );
  if (!open && isIdle) return null;

  const leaves = (id: string) => setDeciding((now) => (now === id ? null : now));
  const makeBack = (id: string) => setBacked((now) => (now.includes(id) ? now : [...now, id]));
  const toggleSpread = () => {
    goOn();
    setSpread((now) => !now);
  };
  const letGo = (id: string) => {
    table.current?.giveBack(id);
    leaves(id);
    setKept((now) => now.filter((card) => card.id !== id));
    // The last card has left: the deck goes, and the focus goes to what stands in its place.
    if (listed.current.length === 0 && isFocusFree(deck.current)) focusAfterRemoval(null, id);
  };
  const keep = (card: NeedsYouCard) => {
    setKept((now) => [...now.filter(({ id }) => id !== card.id), card]);
    onLeaving?.(true);
  };
  /** The card stays over the pile until its decision is there; then it goes its way. */
  const decide = async (card: NeedsYouCard, input: CardActInput) => {
    if (!onAct) return { ok: false as const, error: "" };
    table.current?.keep(card.id);
    setTurned(null);
    setDeciding(card.id);
    keep(card);
    const result = await onAct(card.id, input).catch((error: unknown) => {
      letGo(card.id);
      throw error;
    });
    if (!result.ok) letGo(card.id);
    else void finish(card, doneNote(result.card));
    return result;
  };
  const finish = async (card: NeedsYouCard, note: ReturnType<typeof doneNote>) => {
    const { id } = card;
    try {
      // The list is drawn again a moment after the answer.
      await table.current?.wait(50);
      // The person went on: the line over the deck says what it came to.
      if (!waits.current.includes(id)) return;
      if (note) {
        const seal = drawSeal(sealWord(note), cardPaper(card), new Date());
        await table.current?.seal(id, seal);
        await table.current?.wait(READ_SEAL);
        leaves(id);
        if (listed.current.includes(id)) seal.remove();
        else await table.current?.leave(id, doneSpot(deck.current));
      } else {
        leaves(id);
        if (!listed.current.includes(id)) await table.current?.putOff(id);
      }
    } finally {
      letGo(id);
    }
  };
  const dismiss = async (card: NeedsYouCard, action: CardDismissAction) => {
    table.current?.keep(card.id);
    setTurned(null);
    keep(card);
    dismissed.current.add(card.id);
    onDismiss?.(card, action);
    focusAfterRemoval(deck.current, card.id);
    await table.current?.throwOut(card.id);
    letGo(card.id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && (wide || turned)) {
      if (wide) deck.current?.focus({ preventScroll: true });
      setSpread(false);
      setTurned(null);
      event.preventDefault();
      return;
    }
    const by =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (by === 0) return;
    if (wide) {
      // The focus goes from card to card, and the card with the focus stands up.
      const picks = surface.current?.querySelectorAll<HTMLElement>("[data-seat] > button");
      const next = Math.min(shown.length - 1, Math.max(0, up === null ? 0 : up + by));
      picks?.[next]?.focus({ preventScroll: true });
      event.preventDefault();
      return;
    }
    // Only with the focus on the deck itself: inside a card the arrow keys move in its fields.
    if (event.target !== event.currentTarget) return;
    if (by > 0) send();
    else show(at - 1);
    event.preventDefault();
  };

  // From the front to the back, so the front card is the first one for the keyboard. A card on its
  // way out is drawn after them, over the pile.
  const byId = new Map([...kept, ...cards].map((card) => [card.id, card]));
  const others = [...new Set([...aloft, ...kept.map(({ id }) => id)])].filter(
    (id) => !shown.includes(id) && byId.has(id),
  );
  const seats = [...shown, ...others].map((id) => ({
    card: byId.get(id) as NeedsYouCard,
    depth: order.indexOf(id),
  }));
  // In the spread the cards read two at a time, from the left.
  const reads = isStill ? shown.filter((id) => !read.includes(id)).slice(0, READS.most) : [];
  const lit = byId.get((wide && up !== null && shown[up]) || (staged ?? "")) ?? open ?? kept[0];
  const paperOf = (card: NeedsYouCard) => ownCard?.(card)?.paper ?? cardPaper(card);
  const words = pileWords({ waiting, cards: count, working: 0, done: 0, doneCapped: false });
  return (
    <section
      ref={deck}
      className="card-deck"
      aria-labelledby={headingId}
      aria-roledescription="card stack"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the deck takes the arrow keys.
      tabIndex={0}
      onKeyDown={onKeyDown}
      data-card-stack="large"
    >
      <Light
        papers={[...new Set([...cards, ...kept].map(paperOf))]}
        lit={lit ? paperOf(lit) : null}
      />
      <div className="card-deck-room">
        <DeckHeader
          title={title ?? words.title}
          heading={{ id: headingId, tabIndex: -1, [HEADING]: "" }}
          notes={notes}
          done={done}
          actions={actions}
          at={at}
          count={count}
          spread={wide}
          onNear={() => setNear(true)}
          onSpread={own ? undefined : toggleSpread}
          onPrevious={() => show(at - 1)}
          onNext={() => (spread ? show(at + 1) : send())}
        />
        <div
          ref={surface}
          className="card-deck-table"
          data-deck=""
          data-spread={wide ? "" : undefined}
        >
          {seats.map(({ card, depth }) => {
            // A card of the setup draws its own seat and what stands beside it. Behind the front
            // only its face shows: the card itself would listen and count.
            const drawn = ownCard?.(card);
            const lies = seatOf(depth, { spread: wide, aloft: aloft.includes(card.id) });
            const onHold = wide ? () => table.current?.hold(depth) : undefined;
            return drawn ? (
              <Fragment key={card.id}>
                {depth === 0 ? (
                  <SetupSeatProvider value={seatInFront}>{drawn.node}</SetupSeatProvider>
                ) : (
                  <SetupSeatProvider
                    value={{
                      depth: Math.max(1, lies.depth),
                      under: lies.under,
                      onShow: () => show(at + depth),
                      onHold,
                      onDraw: adopt,
                    }}
                  >
                    {drawn.face}
                  </SetupSeatProvider>
                )}
              </Fragment>
            ) : (
              <AgentCard
                key={card.id}
                projectId={projectId}
                card={card}
                size="large"
                onAct={
                  onAct
                    ? async (cardId, input) => {
                        const result = await decide(card, input);
                        const seat = `[data-seat="${CSS.escape(cardId)}"]`;
                        const isFree = isFocusFree(deck.current?.querySelector(seat));
                        if (result.ok && isFree) focusAfterRemoval(deck.current, cardId);
                        return result;
                      }
                    : undefined
                }
                onDismiss={onDismiss ? (_, action) => void dismiss(card, action) : undefined}
                linked={linkedId === card.id}
                onReply={onReply}
                onSetup={onSetup}
                dismissError={dismissErrors?.[card.id]}
                revision={revisionFor?.(card)}
                front={depth === 0}
                // The next card reads its evidence, so it is there when the card comes to the front.
                behind={depth !== 0 && depth !== 1 && !reads.includes(card.id)}
                frame={(parts) => (
                  <DeckSeat
                    projectId={projectId}
                    parts={parts}
                    depth={lies.depth}
                    gone={depth < 0}
                    hidden={lies.under}
                    stage={
                      card.id === staged
                        ? "front"
                        : card.id === stages.last && !wide
                          ? "leaving"
                          : null
                    }
                    moved={stages.moved}
                    backed={backed.includes(card.id)}
                    picks={wide || depth > 0}
                    onBack={() => makeBack(card.id)}
                    onTurn={() => {
                      makeBack(card.id);
                      setTurned((now) => (now === card.id ? null : card.id));
                    }}
                    onShow={() => show(at + depth)}
                    onHold={onHold}
                    onStageGone={() => setStages((now) => ({ ...now, last: null }))}
                    onRead={() =>
                      setRead((now) => (now.includes(card.id) ? now : [...now, card.id]))
                    }
                  />
                )}
              />
            );
          })}
        </div>
        {footer}
      </div>
    </section>
  );
}

/** The focus is nowhere, or in `place`. A person who went on to write elsewhere keeps it. */
function isFocusFree(place: Element | null | undefined): boolean {
  const active = document.activeElement;
  return !active || active === document.body || place?.contains(active) === true;
}

/** One light for each paper of the deck. The one of the front card is lit, and the others go out. */
function Light({ papers, lit }: { papers: readonly Paper[]; lit: Paper | null }) {
  return (
    <div aria-hidden className="card-deck-light">
      {papers.map((paper) => (
        <i key={paper} data-glow={paper} data-lit={paper === lit ? "" : undefined} />
      ))}
    </div>
  );
}

/** Where a card goes when it is done: the count in the header line, or the note in its place. */
function doneSpot(deck: HTMLElement | null): DOMRect | null {
  const spot =
    deck?.querySelector(".card-deck-papers") ??
    deck?.querySelector("[data-agent-done] > :first-child") ??
    deck?.querySelector(`[${HEADING}]`);
  return spot?.getBoundingClientRect() ?? null;
}
