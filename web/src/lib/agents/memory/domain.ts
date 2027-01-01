import { type CardType, watches } from "@/lib/agents/cards/domain";
import type { Card } from "@/lib/agents/cards/types";
import type { MemoryItem, MemorySignal, NewMemoryItem } from "./types";

/**
 * The pure rules of memory (spec section 7, D23): what a member's answer to a card teaches the
 * agent, how long an item counts, and how the items enter a run's prompt.
 *
 * Signals: a reject with feedback is strong (0.9), a reject without feedback weaker (0.6), an
 * accept positive (0.5), a skip weak (0.3, and the member's own). A new signal on a finding
 * replaces the older one of the same scope: an accept contradicts a reject, so the reject expires.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long an item counts, by where it came from. A member's own item has no end. */
export const MEMORY_TTL_DAYS = {
  rejectWithFeedback: 180,
  reject: 90,
  accept: 90,
  skip: 30,
  agent: 90,
} as const;

export const SIGNAL_CONFIDENCE = {
  rejectWithFeedback: 0.9,
  reject: 0.6,
  accept: 0.5,
  skip: 0.3,
  agent: 0.7,
  member: 1,
} as const;

export type CardSignal = {
  card: Pick<Card, "id" | "projectId" | "organizationId" | "title" | "dedupeKey" | "action">;
  signal: MemorySignal;
  actor: { id: string; name: string };
  feedback?: string;
  now: Date;
};

/** What a member's answer to a card teaches: the item to keep, in its scope. */
export function cardFeedbackItem({
  card,
  signal,
  actor,
  feedback,
  now,
}: CardSignal): NewMemoryItem {
  const what = card.action ? `"${card.title}" (${card.action.operationId})` : `"${card.title}"`;
  const base = {
    projectId: card.projectId,
    organizationId: card.organizationId,
    kind: "feedback" as const,
    source: "card" as const,
    sourceId: card.id,
    findingKey: findingKeyOf(card),
    signal,
    authorId: actor.id,
    authorName: actor.name,
  };
  switch (signal) {
    case "reject":
      return feedback
        ? {
            ...base,
            scope: "project",
            userId: null,
            content: `${actor.name} rejected the card ${what}: ${sentence(feedback)} Do not propose it again unless the facts change.`,
            confidence: SIGNAL_CONFIDENCE.rejectWithFeedback,
            expiresAt: after(now, MEMORY_TTL_DAYS.rejectWithFeedback),
          }
        : {
            ...base,
            scope: "project",
            userId: null,
            content: `${actor.name} rejected the card ${what} without a reason.`,
            confidence: SIGNAL_CONFIDENCE.reject,
            expiresAt: after(now, MEMORY_TTL_DAYS.reject),
          };
    case "accept":
      return {
        ...base,
        scope: "project",
        userId: null,
        content: `${actor.name} accepted the card ${what}: the team wants this kind of change.`,
        confidence: SIGNAL_CONFIDENCE.accept,
        expiresAt: after(now, MEMORY_TTL_DAYS.accept),
      };
    case "skip":
      return {
        ...base,
        scope: "user",
        userId: actor.id,
        content: `${actor.name} skipped the card ${what}.`,
        confidence: SIGNAL_CONFIDENCE.skip,
        expiresAt: after(now, MEMORY_TTL_DAYS.skip),
      };
  }
}

/**
 * The finding a card is about: its dedupe key, else its title. The next run that reports the same
 * finding gives the same key, so its feedback is found.
 */
export function findingKeyOf(card: { dedupeKey: string | null; title: string }): string {
  return card.dedupeKey ?? titleKey(card.title);
}

/** The finding key of a card that has no dedupe key. */
export function titleKey(title: string): string {
  return `title:${title.trim().toLowerCase().replace(/\s+/g, " ")}`;
}

/**
 * Whether the feedback on a card also counts for a card of type `next` with the same finding. A
 * card that watches the problem and a card that fixes it are two different questions: a rejected
 * alert says nothing about the fix. With no card type (its card is gone), the feedback counts.
 */
export function rejectStops(rejected: CardType | null, next: CardType): boolean {
  return rejected === null || !watches(rejected) || watches(next);
}

/** Whether an item still counts at `now`. */
export function isLive(item: Pick<MemoryItem, "expiresAt">, now: Date): boolean {
  return item.expiresAt === null || item.expiresAt.getTime() > now.getTime();
}

/** The end of an item the agent saves. */
export function agentItemExpiry(now: Date): Date {
  return after(now, MEMORY_TTL_DAYS.agent);
}

/**
 * The memory section of a run's system prompt: each item with its id, so the agent cites it as
 * `[memory:<id>]`. Empty without items.
 */
export function memoryPromptBlock(items: readonly MemoryItem[]): string {
  if (items.length === 0) return "";
  const lines = items.map((item) => {
    const origin = [
      item.scope === "user" ? "this member's" : "project",
      item.kind,
      `from ${item.source}`,
      `confidence ${item.confidence.toFixed(1)}`,
      ...(item.cardType ? [`card type ${item.cardType}`] : []),
      ...(item.findingKey ? [`finding ${item.findingKey}`] : []),
    ].join(", ");
    return `- [memory:${item.id}] (${origin}) ${item.content}`;
  });
  return ["Memory (what the team taught you; the relevant items only):", ...lines].join("\n");
}

/** The member's feedback as one sentence: it ends with its own mark, or a full stop. */
function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function after(now: Date, days: number): Date {
  return new Date(now.getTime() + days * DAY_MS);
}
