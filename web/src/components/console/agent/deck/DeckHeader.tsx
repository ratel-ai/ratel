"use client";

import { Popover, PopoverContent, PopoverTrigger } from "@ratel/design-system/popover";
import type { ComponentProps, ReactNode } from "react";
import { RecentWork } from "../OverviewBriefing";
import { PileNav } from "../PileNav";
import type { DoneLately } from "./in-deck";

/** The finished cards that show beside their count. */
const PAPERS_SHOWN = 3;

/** The line over the deck: what waits, what was done lately, and the way through the cards. */
export function DeckHeader({
  title,
  heading,
  notes,
  done,
  actions,
  at,
  count,
  onPrevious,
  onNext,
}: {
  title: string;
  heading: ComponentProps<"h2"> & Record<`data-${string}`, string>;
  notes?: ReactNode;
  done?: DoneLately;
  actions?: ReactNode;
  at: number;
  count: number;
  onPrevious: () => void;
  onNext: () => void;
}) {
  return (
    <header className="card-deck-line">
      <h2 {...heading}>{title}</h2>
      {done?.note ?? (
        <>
          {done?.count ? <Done count={done.count} rows={done.rows} /> : null}
          {notes ? <div className="card-deck-notes">{notes}</div> : null}
        </>
      )}
      <div className="card-deck-side">
        {actions}
        {count > 1 ? (
          <PileNav at={at} count={count} onPrevious={onPrevious} onNext={onNext} size="icon" />
        ) : null}
      </div>
    </header>
  );
}

/** The count of the finished cards, with their papers. It opens the list of them. */
function Done({ count, rows }: { count: string; rows: DoneLately["rows"] }) {
  const papers = (
    <span aria-hidden className="card-deck-papers">
      {(rows.length > 0 ? rows.slice(0, PAPERS_SHOWN).reverse() : [null]).map((row) => (
        <i key={row?.id ?? "one"} data-glow={row?.paper ?? "evergreen"} />
      ))}
    </span>
  );
  const words = (
    <span>
      {count} done<span className="card-deck-wide"> this week</span>
    </span>
  );
  if (rows.length === 0) {
    return (
      <p className="card-deck-done">
        {papers}
        {words}
      </p>
    );
  }
  return (
    <Popover>
      <PopoverTrigger className="card-deck-done" data-card-deck-done="">
        {papers}
        {words}
      </PopoverTrigger>
      <PopoverContent className="w-96 max-w-[calc(100vw-2rem)]">
        <RecentWork rows={rows} />
      </PopoverContent>
    </Popover>
  );
}
