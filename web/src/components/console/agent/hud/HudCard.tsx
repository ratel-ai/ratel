"use client";

import { IconButton } from "@ratel/design-system/button";
import { DeckCardTopic } from "@ratel/design-system/deck-card";
import { paperStyle } from "@ratel/design-system/paper";
import { Maximize2, Minimize2 } from "lucide-react";
import dynamic from "next/dynamic";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cardPaper, cardPictogram, drawnFromCard, hasPicture } from "@/lib/views/home/card-paper";
import { topicWords } from "@/lib/views/home/card-topic";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import type { CardParts } from "../AgentCard";
import { CardPointerProvider } from "../CardPointer";
import { DeckWords } from "../deck/DeckWords";
import type { CardEvidenceView } from "../evidence/CardEvidence";
import { HudLandscape } from "./HudLandscape";

/**
 * A card of the floating agent in the deck: the same print as on the Overview, in a wide form. The
 * picture is at the left and the words are at the right. When the card opens, the picture goes to the
 * top at the full width, and what stands beside a card on the Overview stands under its words. In a
 * narrow place the picture is over the words from the start. A card with no picture has only words.
 *
 * `AgentCard` has all that a card does; the pile is `HudDeck` (`NeedsYouCards`).
 */

const HudPicture = dynamic(() => import("./HudPicture").then((all) => all.HudPicture), {
  ssr: false,
  // Its own fallback: the words of the card never wait for the picture.
  loading: () => null,
});

/** Under this width the picture is over the words. */
const NARROW = 480;

export type CardGrowth = { grown: boolean; onGrow: (grown: boolean) => void };

/** `rest`: beside the words. `narrow`: a low band over them. `open`: a wide picture over them. */
export type HudForm = "rest" | "narrow" | "open";

export function HudCard({
  projectId,
  parts,
  nav,
  front,
  bare,
  growth,
}: {
  projectId: string;
  parts: CardParts;
  /** The arrows of the pile. */
  nav?: ReactNode;
  front: boolean;
  /** Further back in the pile only its paper shows. */
  bare: boolean;
  growth?: CardGrowth;
}) {
  const { card, title, summary, severe, severity, state, article, view } = parts;
  const paper = cardPaper(card);
  const id = useId();
  // A card on its way out of the pile: its picture is there at once.
  const isLeaving = article["data-card-ghost"] !== undefined;
  const sheet = useRef<HTMLElement>(null);
  const isNarrow = useNarrow(sheet);
  const [own, setOwn] = useState(false);
  // On its own, a card that goes behind another one closes.
  if (!growth && own && !front) setOwn(false);
  const [scrolled, setScrolled] = useState(false);
  const picture = card.setup ? "landscape" : showsPicture(card, view) ? "plate" : null;
  const more =
    !card.setup &&
    Boolean(view || card.why || card.action || card.origin || parts.cut.title || parts.cut.summary);
  const grown = more && (growth?.grown ?? own);
  const form: HudForm = grown ? "open" : isNarrow ? "narrow" : "rest";
  // Beside the arrows there is no room for the age: the open card has it on its own line.
  const age = nav ? (grown ? parts.age : null) : null;
  // A picture draws itself one time: in the other form of the card it stands there at once.
  const [drawn, setDrawn] = useState({ form, isSeen: false });
  if (isNarrow !== null && drawn.form !== form) {
    setDrawn({ form, isSeen: drawn.isSeen || drawn.form === "open" || form === "open" });
  }
  const isBare = useLate(bare);
  const said = severe || state || parts.version || age;
  // A card with nothing more can come to the front of an open pile: it closes the pile too.
  const isOpen = grown || Boolean(growth?.grown);
  const label = isOpen ? "Close the card" : "Open the card";
  return (
    <article
      {...article}
      ref={sheet}
      className="hud-card"
      data-ground={paper}
      data-paper={paper}
      data-form={form}
      data-picture={picture ?? undefined}
      data-narrow={isNarrow ? "" : undefined}
      data-scrolled={grown && scrolled ? "" : undefined}
      style={paperStyle(paper)}
    >
      {isBare || isNarrow === null ? null : (
        <CardPointerProvider>
          <header className="hud-card-head">
            <DeckCardTopic words={topicWords(card)} pictogram={cardPictogram(card)} />
            <div className="hud-card-end">
              {severe ? null : severity}
              {nav ? null : parts.age}
              {nav}
              {parts.menu}
              {more || isOpen ? (
                <IconButton
                  label={label}
                  size="icon-sm"
                  aria-expanded={isOpen}
                  aria-controls={grown ? id : undefined}
                  icon={isOpen ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
                  onClick={() => (growth?.onGrow ?? setOwn)(!isOpen)}
                  data-card-grow=""
                />
              ) : null}
            </div>
          </header>
          <div
            className="hud-card-scroll"
            onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 8)}
          >
            {picture ? (
              <div className="hud-card-picture">
                {card.setup ? (
                  <HudLandscape setup={card.setup} />
                ) : (
                  <HudPicture
                    key={form}
                    card={card}
                    view={view}
                    form={form}
                    isNarrow={isNarrow}
                    isSeen={drawn.isSeen}
                    still={!front || isLeaving}
                  />
                )}
              </div>
            ) : null}
            <div className="hud-card-words">
              {picture === "plate" ? <TestInWords card={card} /> : null}
              {said ? (
                <div className="hud-card-over">
                  {severe ? severity : null}
                  {state}
                  {parts.version}
                  {age}
                </div>
              ) : null}
              <h3 ref={title.ref} id={title.id} className="hud-card-title" title={card.title}>
                <span data-card-words>{card.title}</span>
              </h3>
              <p ref={summary.ref} id={summary.id} className="hud-card-text">
                <span data-card-words>{card.summary}</span>
              </p>
              {parts.outcome}
              {grown ? (
                <div id={id} className="hud-card-evidence" data-split-evidence="">
                  {parts.evidence ?? (
                    <DeckWords projectId={projectId} card={card} cut={parts.cut} />
                  )}
                </div>
              ) : null}
            </div>
          </div>
          {parts.actions ? (
            <div className="deck-card-actions hud-card-actions">{parts.actions}</div>
          ) : null}
        </CardPointerProvider>
      )}
    </article>
  );
}

/** Whether this card, on this surface, has a picture: one that nobody can read here has none. */
function showsPicture(card: NeedsYouCard, view: CardEvidenceView | null): boolean {
  if (!hasPicture(card)) return false;
  // The ring of a test needs only the card. The other pictures are drawn where evidence is read.
  return Boolean((drawnFromCard(card) && card.fix?.eval?.total) || view?.reader || view?.held);
}

/** The count of a test, which only the ring shows, for a screen reader. */
function TestInWords({ card }: { card: NeedsYouCard }) {
  const test = card.fix?.eval;
  if (!test) return null;
  return (
    <p className="sr-only">
      {test.after} of {test.total} cases pass with the fix, {test.before} before it.
    </p>
  );
}

/** A card on its way to the back keeps what is on it until it lies under the pile, in ms. */
const TO_THE_BACK = 500;

/** True a while after `bare` is, and false at once. */
function useLate(bare: boolean): boolean {
  const [isLate, setLate] = useState(bare);
  if (!bare && isLate) setLate(false);
  useEffect(() => {
    if (!bare) return;
    const timer = setTimeout(() => setLate(true), TO_THE_BACK);
    return () => clearTimeout(timer);
  }, [bare]);
  return bare && isLate;
}

/** Null until the first measure, which is before the first paint. */
function useNarrow(sheet: RefObject<HTMLElement | null>): boolean | null {
  const [isNarrow, setNarrow] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    const node = sheet.current;
    if (!node) return;
    const measure = () => {
      if (node.offsetWidth > 0) setNarrow(node.offsetWidth < NARROW);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [sheet]);
  return isNarrow;
}
