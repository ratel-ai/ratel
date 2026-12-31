import type { Paper } from "@ratel/design-system/paper";
import type { Card } from "@/lib/agents/cards/types";
import { agentHref } from "@/lib/agents/paths";
import { isFixHandoff, isFixPublish, publishedOf } from "@/lib/views/fix-requests/handoff";
import { cardPaper, cardPictogram, type Pictogram } from "@/lib/views/home/card-paper";

/**
 * What the agent's cards came to lately, for the Overview's conversation: the cards finished in the
 * last seven days (accepted and applied, dismissed, read, or failed when applied), newest first,
 * each with who did it. A fix's hand-off says "Handed off": Ratel applied nothing. An "Approve &
 * publish" names the version it made live, or says that nothing went live. Open cards stay in the
 * stack; a card being applied is not finished. Pure.
 */

export type FinishedCard = Pick<
  Card,
  | "id"
  | "projectId"
  | "threadId"
  | "kind"
  | "title"
  | "status"
  | "outcome"
  | "resolvedBy"
  | "resolvedByName"
  | "resolvedAt"
  | "failure"
  | "updatedAt"
  | "action"
  | "result"
  | "visual"
  | "severity"
>;

export interface RecentWorkRow {
  id: string;
  title: string;
  /** What came of it. */
  came: "applied" | "handed_off" | "dismissed" | "read" | "failed";
  /** The same in words, with who: "Accepted and applied by Roby". */
  done: string;
  tone: "success" | "danger" | "neutral";
  /** When it was finished, ISO. */
  at: string;
  href: string;
  /** The paper of the card and the sign of its type, for the deck. */
  paper: Paper;
  pictogram: Pictogram;
}

/** How far back the list goes, and how long it gets. */
const RECENT_MS = 7 * 24 * 60 * 60 * 1_000;
export const RECENT_LIMIT = 5;

export function recentWork(
  cards: readonly FinishedCard[],
  { viewer, now }: { viewer: string; now: Date },
): RecentWorkRow[] {
  const since = now.getTime() - RECENT_MS;
  return cards
    .map((card) => ({ card, at: card.resolvedAt ?? card.updatedAt }))
    .filter(({ card, at }) => finished(card) && at.getTime() >= since)
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, RECENT_LIMIT)
    .map(({ card, at }) => ({
      id: card.id,
      title: card.title,
      came: came(card),
      done: doneLine(card, viewer),
      tone:
        card.status === "failed" ? "danger" : card.outcome === "accepted" ? "success" : "neutral",
      at: at.toISOString(),
      href: agentHref(card.projectId, card.threadId),
      // Where the card came from is not read here: an answer has the paper of an update.
      paper: cardPaper({ ...card, origin: null }),
      pictogram: cardPictogram({ ...card, origin: null }),
    }));
}

function finished(card: FinishedCard): boolean {
  return card.status === "resolved" || card.status === "acknowledged" || card.status === "failed";
}

function came(card: FinishedCard): RecentWorkRow["came"] {
  if (card.status === "failed") return "failed";
  if (card.status === "acknowledged") return "read";
  if (card.outcome !== "accepted") return "dismissed";
  return isFixHandoff(card.action) ? "handed_off" : "applied";
}

function doneLine(card: FinishedCard, viewer: string): string {
  const who =
    card.resolvedBy === viewer ? "you" : card.resolvedBy ? (card.resolvedByName ?? null) : null;
  const by = who ? ` by ${who}` : "";
  const handoff = isFixHandoff(card.action);
  const why = card.failure ? `: ${card.failure}` : ".";
  if (isFixPublish(card.action) && card.outcome === "accepted") {
    if (card.status === "failed") {
      return `Approve & publish${by} failed${why.replace(/\.?$/, ".")} Nothing was published.`;
    }
    const published = publishedOf(card.result);
    if (card.status === "resolved" && published) {
      return `Approved and published as ${published.promptName} v${published.version}${by}`;
    }
  }
  if (card.status === "failed") {
    return handoff ? `The hand-off${by} failed${why}` : `Accepted${by}, but it failed${why}`;
  }
  if (card.status === "acknowledged") return `Read${by}`;
  if (card.outcome !== "accepted") return `Dismissed${by}`;
  return handoff ? `Handed off${by}` : `Accepted and applied${by}`;
}
