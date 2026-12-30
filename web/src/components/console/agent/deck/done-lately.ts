import type { ReactNode } from "react";
import type { RecentWorkRow } from "@/lib/agents/cards/recent-work";

/** What the header line of the deck says of the finished cards, and opens. */
export type DoneLately = {
  /** How many were done this week, such as "5+"; null when none was. */
  count: string | null;
  rows: readonly RecentWorkRow[];
  /** What the last Accept or Ok came to: it stands in the place of the count for some seconds. */
  note?: ReactNode;
};
