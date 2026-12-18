import { randomUUID } from "node:crypto";
import { SHOW_CARD_PINNED_MS, type ShowCard, type ShowCards } from "@/lib/mcp/show/cards";

/**
 * The demo's cards, in this process: the platform keeps them in Postgres (lib/mcp/show/cards.ts),
 * with the same rules, and the demo has no database.
 */
export function memoryShowCards(now: () => number = Date.now): ShowCards {
  const cards = new Map<
    string,
    ShowCard & { owner: string; chat: string; pinnedUntil: number | null }
  >();
  const mine = (owner: string, id: string) => {
    const card = cards.get(id);
    return card && card.owner === owner ? card : null;
  };
  const plain = (card: ShowCard): ShowCard => ({
    id: card.id,
    projectId: card.projectId,
    version: card.version,
    title: card.title,
    blocks: card.blocks,
    lines: card.lines,
    updatedAt: card.updatedAt,
  });
  return {
    async open(owner, chat, projectId, content) {
      const card = {
        id: randomUUID(),
        projectId,
        version: 1,
        ...content,
        updatedAt: new Date(now()),
        owner,
        chat,
        pinnedUntil: null,
      };
      cards.set(card.id, card);
      // The oldest go first: a Map keeps its insertion order.
      while (cards.size > 50) cards.delete(cards.keys().next().value as string);
      return plain(card);
    },
    async get(owner, id) {
      const card = mine(owner, id);
      return card ? plain(card) : null;
    },
    async set(owner, id, content) {
      const card = mine(owner, id);
      if (!card) return null;
      Object.assign(card, content, { version: card.version + 1, updatedAt: new Date(now()) });
      return plain(card);
    },
    async shown(owner, id, shownAs) {
      const card = mine(owner, id);
      if (card) card.pinnedUntil = shownAs === "inline" ? null : now() + SHOW_CARD_PINNED_MS;
    },
    async pinned(owner, chat) {
      const pinned = [...cards.values()]
        .filter(
          (card) => card.owner === owner && card.chat === chat && (card.pinnedUntil ?? 0) > now(),
        )
        .sort((a, b) => (b.pinnedUntil ?? 0) - (a.pinnedUntil ?? 0));
      return pinned[0] ? plain(pinned[0]) : null;
    },
  };
}
