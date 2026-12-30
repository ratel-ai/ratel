"use client";

import {
  type ComponentProps,
  type ReactNode,
  type Ref,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "../cn";
import { Pictogram } from "./dot-matrix";
import { type Paper, paperStyle } from "./paper";

/**
 * A card as a sheet of printed paper (DESIGN.md, Deck card): a tall sheet with a picture over all of
 * it, one line at the top, and the words and the actions at the bottom. Each size in it is a share of
 * a drawing of 408 px (`--card-u`), so it scales as a print does. Its place gives it `--card-w` and
 * `--card-h`; `--deck-turn` and `--deck-shade` say how it lies in a pile.
 *
 * It knows nothing about what it shows. Its styles are in `deck-card.css`, which the module that
 * draws the first one imports.
 */

/** The size of the drawing. */
export const DECK_CARD = { width: 408, height: 580 } as const;

/** What the words leave to the picture, in px of the screen, from the top and from the bottom. */
export type DeckCardRoom = { width: number; height: number; top: number; bottom: number };

/** The most of the card that the words take, before the text gets fewer lines. */
const WORDS_MOST = 0.6;
/** The lines of the text when nothing is short of room. */
const TEXT_LINES = 3;

export type DeckCardProps = Omit<ComponentProps<"article">, "children" | "title"> & {
  paper: Paper;
  /** The first line (`DeckCardTopic`, and what stands at its end). */
  head: ReactNode;
  /** Over the title, on one small line: a state, a severity. */
  over?: ReactNode;
  /** The title and the text (`DeckCardTitle`, `DeckCardText`), and what follows them. */
  children?: ReactNode;
  actions?: ReactNode;
  /** The picture, over the full card. It is drawn once the words are measured. */
  picture?: (room: DeckCardRoom) => ReactNode;
  /** Over the picture; it can stand out of the card. */
  marks?: (room: DeckCardRoom) => ReactNode;
  /** The other side. It is not there for a reader until the card is turned over (`data-over`). */
  back?: ReactNode;
};

export function DeckCard({
  paper,
  head,
  over,
  children,
  actions,
  picture,
  marks,
  back,
  className,
  ...article
}: DeckCardProps) {
  const { sheet, line, words, room, lines } = useRoom();
  return (
    <article className={cn("deck-card", className)} data-ground={paper} {...article}>
      <div aria-hidden className="deck-card-shadow">
        <i className="deck-card-wide" />
        <i className="deck-card-contact" />
      </div>
      <div ref={sheet} className="deck-card-body">
        <div aria-hidden className="deck-card-edge" />
        <div className="deck-card-front" data-paper={paper} style={paperStyle(paper)}>
          <div aria-hidden className="deck-card-picture">
            {room ? picture?.(room) : null}
          </div>
          <div aria-hidden className="deck-card-grain" />
          <div ref={line} className="deck-card-head">
            {head}
          </div>
          <div ref={words} className="deck-card-words" data-lines={lines}>
            {over ? <div className="deck-card-over">{over}</div> : null}
            {children}
            {actions ? <div className="deck-card-actions">{actions}</div> : null}
          </div>
          <div aria-hidden className="deck-card-sheen" />
          <div aria-hidden className="deck-card-dim" />
          <div aria-hidden className="deck-card-rim" />
        </div>
        {back ? (
          <div className="deck-card-back" data-paper={paper} style={paperStyle(paper)}>
            <div aria-hidden className="deck-card-grain" />
            {back}
            <div aria-hidden className="deck-card-rim" />
          </div>
        ) : null}
        {marks && room ? (
          <div
            className="deck-card-marks"
            data-paper={paper}
            style={{ ...paperStyle(paper), backgroundColor: undefined }}
          >
            {marks(room)}
          </div>
        ) : null}
      </div>
    </article>
  );
}

/** The type as a shape and a word, then the subject, which gets an ellipsis when it is long. */
export function DeckCardTopic({
  words,
  pictogram,
  onTurn,
  onNear,
}: {
  words: readonly string[];
  pictogram: readonly string[];
  /** The sign is a button that turns the card over. */
  onTurn?: () => void;
  /** The pointer or the focus is at that button: the back can get ready. */
  onNear?: () => void;
}) {
  const [type, subject] = words;
  return (
    <>
      {onTurn ? (
        <button
          type="button"
          className="deck-card-suit"
          aria-label="Turn the card over"
          title="Turn the card over"
          data-turn=""
          onClick={onTurn}
          onPointerEnter={onNear}
          onFocus={onNear}
        >
          <Pictogram rows={pictogram} />
        </button>
      ) : (
        <span className="deck-card-suit">
          <Pictogram rows={pictogram} />
        </span>
      )}
      <p className="deck-card-name" title={words.join(" ")}>
        <b>{type}</b>
        {subject ? <span>{subject}</span> : null}
      </p>
    </>
  );
}

/** A title of more letters than this is a step smaller. */
const LONG_TITLE = 60;

/** The conclusion, on three lines at most. */
export function DeckCardTitle({
  long,
  className,
  ...props
}: ComponentProps<"h3"> & { long: boolean }) {
  return (
    <h3 className={cn("deck-card-title", className)} data-long={long ? "" : undefined} {...props} />
  );
}

export const isLongTitle = (title: string) => title.length > LONG_TITLE;

/** Why, on three lines at most, and on fewer when the card is short of room. */
export function DeckCardText({ className, ...props }: ComponentProps<"p">) {
  return <p className={cn("deck-card-text", className)} {...props} />;
}

/**
 * Measures what the words take, for the picture. When they take more than their share of the card,
 * the text gets fewer lines, down to one.
 */
function useRoom(): {
  sheet: Ref<HTMLDivElement>;
  line: Ref<HTMLDivElement>;
  words: Ref<HTMLDivElement>;
  room: DeckCardRoom | null;
  lines: number;
} {
  const sheet = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<DeckCardRoom | null>(null);
  const [lines, setLines] = useState(TEXT_LINES);
  const measure = useCallback(() => {
    const [card, top, block] = [sheet.current, line.current, words.current];
    if (!card || !top || !block || card.offsetHeight === 0) return;
    // Measured with each count of lines, and drawn only with the one that fits.
    let fits = TEXT_LINES;
    for (; fits > 1; fits -= 1) {
      block.dataset.lines = String(fits);
      if (block.offsetHeight <= card.offsetHeight * WORDS_MOST) break;
    }
    block.dataset.lines = String(fits);
    setLines(fits);
    const next = {
      width: card.offsetWidth,
      height: card.offsetHeight,
      top: top.offsetTop + top.offsetHeight,
      bottom: card.offsetHeight - block.offsetTop,
    };
    setRoom((now) =>
      now &&
      now.width === next.width &&
      now.height === next.height &&
      now.top === next.top &&
      now.bottom === next.bottom
        ? now
        : next,
    );
  }, []);
  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(measure);
    for (const part of [sheet.current, words.current]) if (part) observer.observe(part);
    return () => observer.disconnect();
  }, [measure]);
  return { sheet, line, words, room, lines };
}
