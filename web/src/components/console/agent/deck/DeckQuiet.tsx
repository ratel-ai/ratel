"use client";

import "./deck.css";
import "./quiet.css";
import { Pictogram } from "@ratel/design-system/dot-matrix";
import { paperStyle } from "@ratel/design-system/paper";
import Link from "next/link";
import { type CSSProperties, type ReactNode, useState } from "react";
import { RECENT_LIMIT, type RecentWorkRow } from "@/lib/agents/cards/recent-work";

/** The word on a small card: what came of it. */
const CAME: Record<RecentWorkRow["came"], string> = {
  applied: "Applied",
  handed_off: "Handed off",
  dismissed: "Dismissed",
  read: "Read",
  failed: "Failed",
};

/**
 * The deck with no card left: the badger sleeps on the page itself, and under the words lie the cards
 * that were done lately. It is as tall as the deck, so the widgets under it keep their place.
 */
export function DeckQuiet({
  rows,
  count,
  note,
  children,
}: {
  rows: readonly RecentWorkRow[];
  /** How many were done this week, such as "5+"; null when none was. */
  count: string | null;
  /** What the last decision came to. */
  note?: ReactNode;
  /** The way to the agent. */
  children?: ReactNode;
}) {
  const [up, setUp] = useState<string | null>(null);
  const shown = rows.slice(0, RECENT_LIMIT);
  const middle = (shown.length - 1) / 2;
  const title = shown.find(({ id }) => id === up)?.title;
  return (
    <div className="card-deck-room">
      <div className="deck-quiet" data-all-quiet="">
        {note ? <div className="deck-quiet-note">{note}</div> : null}
        <div aria-hidden className="deck-quiet-picture" style={PICTURE} />
        <div className="deck-quiet-words">
          <p className="deck-quiet-title">All quiet</p>
          <p className="deck-quiet-text">
            Nothing needs you. I will bring you a card when that changes.
          </p>
          <div className="deck-quiet-ask">{children}</div>
        </div>
        {shown.length > 0 ? (
          <div className="deck-quiet-done">
            <ul aria-label="Done lately">
              {shown.map((row, at) => (
                <li key={row.id} style={{ "--at": at - middle } as CSSProperties}>
                  <Link
                    href={row.href}
                    aria-label={`${CAME[row.came]}: ${row.title}`}
                    data-paper={row.paper}
                    style={paperStyle(row.paper)}
                    onPointerEnter={() => setUp(row.id)}
                    onPointerLeave={() => setUp(null)}
                    onFocus={() => setUp(row.id)}
                    onBlur={() => setUp(null)}
                  >
                    <Pictogram rows={row.pictogram} />
                    <span>{CAME[row.came]}</span>
                  </Link>
                </li>
              ))}
            </ul>
            <p aria-hidden>{title ?? (count ? `${count} done this week` : "Done lately")}</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

const both = (name: string) =>
  `image-set(url("/landscapes/${name}.avif") type("image/avif"), url("/landscapes/${name}.webp") type("image/webp"))`;

/** `quiet.css` picks the one of the theme, and only that one loads. */
const PICTURE = { "--dark": both("quiet-dark"), "--light": both("quiet-light") } as CSSProperties;
