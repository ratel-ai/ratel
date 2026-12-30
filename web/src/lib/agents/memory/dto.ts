import { agentHref } from "@/lib/agents/paths";
import type { MemoryItem } from "./types";

/** A memory item as the browser and an MCP client get it, with its source. */
export type MemoryItemDto = {
  id: string;
  scope: MemoryItem["scope"];
  kind: MemoryItem["kind"];
  content: string;
  source: MemoryItem["source"];
  sourceId: string | null;
  /** The thread the source opens in: the thread itself, or the card's thread. */
  sourceHref: string | null;
  findingKey: string | null;
  signal: MemoryItem["signal"];
  /** What the card of the feedback asked for: an alert, a scorer, …, a fix, or nothing (a notice). */
  cardType: MemoryItem["cardType"];
  confidence: number;
  authorId: string;
  authorName: string | null;
  /** Who wrote it, as a person reads it. */
  author: string;
  expiresAt: string | null;
  /** The day it stops counting (YYYY-MM-DD, UTC), as a list shows it. */
  expiresOn: string | null;
  createdAt: string;
  updatedAt: string;
};

export function memoryItemDto(item: MemoryItem): MemoryItemDto {
  return {
    id: item.id,
    scope: item.scope,
    kind: item.kind,
    content: item.content,
    source: item.source,
    sourceId: item.sourceId,
    sourceHref: item.sourceThreadId ? agentHref(item.projectId, item.sourceThreadId) : null,
    findingKey: item.findingKey,
    signal: item.signal,
    cardType: item.cardType,
    confidence: item.confidence,
    authorId: item.authorId,
    authorName: item.authorName,
    author: item.authorName ?? item.authorId,
    expiresAt: item.expiresAt?.toISOString() ?? null,
    expiresOn: item.expiresAt?.toISOString().slice(0, 10) ?? null,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

/** The text a host without views reads first. */
export function memorySummary(items: readonly MemoryItem[]): string {
  if (items.length === 0) return "The agent remembers nothing yet.";
  const project = items.filter((item) => item.scope === "project").length;
  const own = items.length - project;
  return `${items.length} memory item${items.length === 1 ? "" : "s"}: ${project} of the project, ${own} of your own.`;
}
