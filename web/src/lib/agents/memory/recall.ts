import { SkillCatalog } from "@ratel-ai/sdk";
import type { MemoryStore } from "./store";
import type { MemoryItem } from "./types";

/**
 * Which memory items go into a run (spec 7, D23): the project's live items and those of the
 * member the run talks to, ranked by the Ratel SDK against the run's work, so only the relevant
 * items enter the prompt. A few items all go in; more are searched (BM25 over the content and the
 * finding key) and only the hits go in.
 */

export const RECALL_LIMIT = 8;

export type RecallInput = {
  projectId: string;
  /** The member the run talks to; null for a routine's run. */
  userId: string | null;
  /** What the run works on: the messages it took. */
  query: string;
  now: Date;
  limit?: number;
};

/** The relevant live items for a run. */
export async function recallMemory(
  store: Pick<MemoryStore, "list">,
  input: RecallInput,
): Promise<MemoryItem[]> {
  const items = await store.list(input.projectId, input.userId, input.now);
  return selectRelevant(items, input.query, input.limit ?? RECALL_LIMIT);
}

/**
 * The items relevant to `query`, at most `limit`. With no more than `limit` items, all of them,
 * the most confident first; with no query, the most confident.
 */
export async function selectRelevant(
  items: readonly MemoryItem[],
  query: string,
  limit: number = RECALL_LIMIT,
): Promise<MemoryItem[]> {
  const byConfidence = [...items].sort((a, b) => b.confidence - a.confidence);
  if (items.length <= limit || query.trim() === "") return byConfidence.slice(0, limit);
  const catalog = new SkillCatalog();
  await catalog.register(
    items.map((item) => ({
      id: item.id,
      name: `${item.kind} ${item.signal ?? ""}`.trim(),
      description: item.content,
      tags: item.findingKey ? [item.findingKey] : [],
    })),
  );
  const byId = new Map(items.map((item) => [item.id, item]));
  return catalog
    .search(query, limit)
    .filter((hit) => hit.score > 0)
    .flatMap((hit) => byId.get(hit.skillId) ?? []);
}
