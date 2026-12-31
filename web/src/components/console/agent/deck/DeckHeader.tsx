"use client";

import { Button } from "@ratel/design-system/button";
import type { Paper } from "@ratel/design-system/paper";
import { Popover, PopoverContent, PopoverTrigger } from "@ratel/design-system/popover";
import { GalleryHorizontalEnd } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { RecentWork } from "../OverviewBriefing";
import { PileNav } from "../PileNav";
import type { DoneLately } from "./done-lately";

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
  spread,
  onSpread,
  onNear,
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
  /** All the cards lie side by side. */
  spread: boolean;
  /** Spreads the cards, or gathers them. Absent, the card in front is not one of the deck. */
  onSpread?: () => void;
  /** The pointer or the focus is at that button: the cards that it shows can get ready. */
  onNear?: () => void;
  onPrevious: () => void;
  onNext: () => void;
}) {
  return (
    <header className="card-deck-line">
      <h2 {...heading}>{title}</h2>
      {done?.note ?? (
        <>
          {done?.count ? <Done {...done} count={done.count} /> : null}
          {notes ? <div className="card-deck-notes">{notes}</div> : null}
        </>
      )}
      <div className="card-deck-side">
        {actions}
        {count > 1 && onSpread ? (
          <Button
            variant="ghost"
            className="card-deck-spread rounded-full"
            aria-pressed={spread}
            onClick={onSpread}
            onPointerEnter={onNear}
            onFocus={onNear}
          >
            <GalleryHorizontalEnd aria-hidden strokeWidth={1.5} />
            {spread ? "Gather" : "Spread out"}
          </Button>
        ) : null}
        {count > 1 ? (
          <PileNav at={at} count={count} onPrevious={onPrevious} onNext={onNext} size="icon" />
        ) : null}
      </div>
    </header>
  );
}

/** The count of the finished cards, with their papers. It opens the list of them. */
function Done({ count, rows }: Pick<DoneLately, "rows"> & { count: string }) {
  const papers = (
    <span aria-hidden className="card-deck-papers">
      {(rows.length > 0 ? rows.slice(0, PAPERS_SHOWN).reverse() : [null]).map((row) => (
        <i key={row?.id ?? "one"} data-glow={shownPaper(row?.paper)} />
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

/** The paper of an update is almost the page: its small paper is the one of the brand. */
const shownPaper = (paper: Paper | undefined): Paper =>
  !paper || paper === "night" ? "evergreen" : paper;
