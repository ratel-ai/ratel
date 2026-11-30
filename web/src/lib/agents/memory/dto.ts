import type { MemoryItem } from "./types";

/** A memory item as the browser and an MCP client get it, with its source. */
export type MemoryItemDto = {
  id: string;
  scope: MemoryItem["scope"];
  kind: MemoryItem["kind"];
  content: string;
  source: MemoryItem["source"];
  sourceId: string | null;
  findingKey: string | null;
  signal: MemoryItem["signal"];
  confidence: number;
  authorId: string;
  authorName: string | null;
  expiresAt: string | null;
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
    findingKey: item.findingKey,
    signal: item.signal,
    confidence: item.confidence,
    authorId: item.authorId,
    authorName: item.authorName,
    expiresAt: item.expiresAt?.toISOString() ?? null,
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
