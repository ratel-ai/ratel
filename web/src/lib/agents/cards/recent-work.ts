import { DONE_STATUSES } from "@/lib/agents/cards/domain";
import type { Card } from "@/lib/agents/cards/types";
import { agentHref } from "@/lib/agents/paths";

/**
 * What the agent's cards came to lately, for the Overview's conversation: the cards finished in the
 * last seven days (accepted and applied, dismissed, read, or failed when applied), newest first,
 * each with who did it. Open cards stay in the stack; a card being applied is not finished. Pure.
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
>;

export interface RecentWorkRow {
  id: string;
  title: string;
  /** What came of it. */
  came: "applied" | "dismissed" | "read" | "failed";
  /** The same in words, with who: "Accepted and applied by Roby". */
  done: string;
  tone: "success" | "danger" | "neutral";
  /** When it was finished, ISO. */
  at: string;
  href: string;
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
    }));
}

function finished(card: FinishedCard): boolean {
  return DONE_STATUSES.includes(card.status);
}

function came(card: FinishedCard): RecentWorkRow["came"] {
  if (card.status === "failed") return "failed";
  if (card.status === "acknowledged") return "read";
  return card.outcome === "accepted" ? "applied" : "dismissed";
}

function doneLine(card: FinishedCard, viewer: string): string {
  const who =
    card.resolvedBy === viewer ? "you" : card.resolvedBy ? (card.resolvedByName ?? null) : null;
  const by = who ? ` by ${who}` : "";
  if (card.status === "failed") {
    return `Accepted${by}, but it failed${card.failure ? `: ${card.failure}` : "."}`;
  }
  if (card.status === "acknowledged") return `Read${by}`;
  return card.outcome === "accepted" ? `Accepted and applied${by}` : `Dismissed${by}`;
}
