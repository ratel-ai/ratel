import { randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import type { McpAuthContext } from "@/lib/mcp/auth";
import type { ShownBlock } from "@/lib/mcp/show/blocks";
import { mcpShowCards } from "@/lib/mcp/show/schema";
import type { getDb } from "@/lib/platform/db/client";

/**
 * The cards that `show` drew, in Postgres (schema.ts): the server keeps no session and runs as
 * several tasks, so the panel's reads and the model's calls meet here.
 *
 * A card belongs to its caller and its chat: the token that the chat's first show named, which the
 * model passes back (newChatToken). No chat id comes from the host, so this is how a show in one
 * chat never lands in another chat's panel.
 *
 * A card is pinned while its view, in the side panel, reads it: each read moves `pinned_until` a
 * moment ahead, and a read from the chat clears it. A panel that stopped reading (its chat closed)
 * stops counting after SHOW_CARD_PINNED_MS.
 */

/** A pinned card reads about every 3 s, or 15 s while its page is hidden: past this, unpinned. */
export const SHOW_CARD_PINNED_MS = 45_000;
/** A read moves `pinned_until` only when less than this is left of it: about one write in 10 s. */
const PIN_REFRESH_MS = SHOW_CARD_PINNED_MS - 10_000;
/** A card nobody changed for this long is gone: no read reaches it, and the next show deletes it. */
const CARD_KEPT_MS = 24 * 60 * 60 * 1000;

/** Where a view is shown, as the host's display mode names it. */
export const SHOWN_AS = ["inline", "fullscreen", "pip"] as const;
export type ShownAs = (typeof SHOWN_AS)[number];

export interface ShowCard {
  id: string;
  projectId: string;
  version: number;
  title: string | null;
  blocks: ShownBlock[];
  /** One line per block, as the model read them. */
  lines: string[];
  updatedAt: Date;
}

/** What a show draws on a card: the project of its blocks, and the blocks. */
export type ShowCardContent = Pick<ShowCard, "projectId" | "title" | "blocks" | "lines">;

/** The cards of one caller (`cardOwner`): no call reaches another caller's. */
export interface ShowCards {
  open(owner: string, chat: string, content: ShowCardContent): Promise<ShowCard>;
  get(owner: string, id: string): Promise<ShowCard | null>;
  /** New content, as the card's next version. */
  set(owner: string, id: string, content: ShowCardContent): Promise<ShowCard | null>;
  /** A read by the card's view, shown where `shownAs` says: pinned in the panel, or not. */
  shown(owner: string, id: string, shownAs: ShownAs): Promise<void>;
  /** The card of this chat pinned in the side panel now: the latest pinned, or none. */
  pinned(owner: string, chat: string): Promise<ShowCard | null>;
}

/** A chat's token, named by its first show: `c_` and 8 hex. */
export function newChatToken(): string {
  return `c_${randomBytes(4).toString("hex")}`;
}

/**
 * Whose cards a call reaches: the person, or the project for a project's own key. A card keeps what
 * its blocks read, so the keys with no content access have cards of their own.
 */
export function cardOwner(auth: McpAuthContext, content: boolean): string {
  if (auth.kind === "oauth") return `user:${auth.userId}`;
  return `project:${auth.projectId}${content ? "" : ":no-content"}`;
}

export type ShowCardsDb = Pick<ReturnType<typeof getDb>, "select" | "insert" | "update" | "delete">;

const columns = {
  id: mcpShowCards.id,
  projectId: mcpShowCards.projectId,
  version: mcpShowCards.version,
  title: mcpShowCards.title,
  blocks: mcpShowCards.blocks,
  lines: mcpShowCards.lines,
  updatedAt: mcpShowCards.updatedAt,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function showCardsIn(db: ShowCardsDb, now: () => number = Date.now): ShowCards {
  const at = (offset = 0) => new Date(now() + offset);
  const kept = () => gt(mcpShowCards.updatedAt, at(-CARD_KEPT_MS));
  const mine = (owner: string, id: string) =>
    and(eq(mcpShowCards.owner, owner), eq(mcpShowCards.id, id), kept());
  return {
    async open(owner, chat, content) {
      // Every caller's expired cards, not only this one's: a caller who stopped drawing keeps none.
      await db.delete(mcpShowCards).where(lt(mcpShowCards.updatedAt, at(-CARD_KEPT_MS)));
      const [card] = await db
        .insert(mcpShowCards)
        .values({ owner, chat, ...content, updatedAt: at() })
        .returning(columns);
      return card;
    },
    async get(owner, id) {
      if (!UUID.test(id)) return null;
      const [card] = await db.select(columns).from(mcpShowCards).where(mine(owner, id)).limit(1);
      return card ?? null;
    },
    async set(owner, id, content) {
      if (!UUID.test(id)) return null;
      const [card] = await db
        .update(mcpShowCards)
        .set({ ...content, version: sql`${mcpShowCards.version} + 1`, updatedAt: at() })
        .where(mine(owner, id))
        .returning(columns);
      return card ?? null;
    },
    async shown(owner, id, shownAs) {
      if (!UUID.test(id)) return;
      if (shownAs === "inline") {
        await db
          .update(mcpShowCards)
          .set({ pinnedUntil: null })
          .where(and(mine(owner, id), sql`${mcpShowCards.pinnedUntil} is not null`));
        return;
      }
      await db
        .update(mcpShowCards)
        .set({ pinnedUntil: at(SHOW_CARD_PINNED_MS) })
        .where(
          and(
            mine(owner, id),
            or(isNull(mcpShowCards.pinnedUntil), lt(mcpShowCards.pinnedUntil, at(PIN_REFRESH_MS))),
          ),
        );
    },
    async pinned(owner, chat) {
      const [card] = await db
        .select(columns)
        .from(mcpShowCards)
        .where(
          and(
            eq(mcpShowCards.owner, owner),
            eq(mcpShowCards.chat, chat),
            gt(mcpShowCards.pinnedUntil, at()),
            kept(),
          ),
        )
        .orderBy(desc(mcpShowCards.pinnedUntil))
        .limit(1);
      return card ?? null;
    },
  };
}
