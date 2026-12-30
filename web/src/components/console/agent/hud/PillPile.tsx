import { PAPERS, paperEdge } from "@ratel/design-system/paper";
import type { CSSProperties } from "react";
import { cardPaper } from "@/lib/views/home/card-paper";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import "./hud-card.css";

/** The papers that show over the pill: the front card and up to four behind it. */
const SHOWN = 5;

/**
 * The closed floating agent holds the pile: the papers of its cards show as thin edges over the pill,
 * the front one lowest. Decoration: the pill says how many there are.
 */
export function PillPile({
  cards,
  front,
}: {
  cards: readonly NeedsYouCard[];
  /** The card in front of the pile. */
  front: string | null;
}) {
  const at = Math.max(
    0,
    cards.findIndex(({ id }) => id === front),
  );
  const shown = [...cards.slice(at), ...cards.slice(0, at)].slice(0, SHOWN);
  if (shown.length === 0) return null;
  return (
    <span aria-hidden className="hud-pill-pile">
      {shown.map((card, depth) => {
        const paper = cardPaper(card);
        return (
          <i
            key={card.id}
            style={
              {
                "--depth": depth,
                zIndex: SHOWN - depth,
                backgroundColor: paperEdge(paper),
                borderColor: PAPERS[paper].edge,
              } as CSSProperties
            }
          />
        );
      })}
    </span>
  );
}
