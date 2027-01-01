import { and, desc, eq, gt, inArray, isNull, or, type SQL } from "drizzle-orm";
import { type CardType, cardTypeOf, watches } from "@/lib/agents/cards/domain";
import type { CardAction } from "@/lib/agents/cards/types";
import { agentCards, agentMemoryItems } from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";
import { rejectStops } from "./domain";
import type {
  MemoryItem,
  MemoryKind,
  MemoryScope,
  MemorySignal,
  MemorySource,
  NewMemoryItem,
} from "./types";

/**
 * `MemoryStore` over `agent_memory_items`. A read returns only live items (no `expiresAt`, or one
 * after now). `recordFeedback` replaces the live feedback of the same finding and scope in one
 * transaction: a member's new answer to a finding wins over the older one. The answer to a card that
 * watches the problem and the answer to its fix stand side by side. Each item names the
 * thread its source opens in (`sourceThreadId`): its own thread, or the thread of its card. The type
 * of the card is read from the card too, so an item of an older version has it.
 */

export type MemoryChange = {
  content?: string;
  expiresAt?: Date | null;
  authorId?: string;
  authorName?: string | null;
};

export interface MemoryStore {
  /** The project's live items and the member's own, the newest first. */
  list(projectId: string, userId: string | null, now: Date): Promise<MemoryItem[]>;
  get(id: string): Promise<MemoryItem | null>;
  create(item: NewMemoryItem, now: Date): Promise<MemoryItem>;
  update(id: string, change: MemoryChange, now: Date): Promise<MemoryItem | null>;
  remove(id: string): Promise<boolean>;
  /** Keep a card's feedback; the live feedback of the same finding and scope expires. */
  recordFeedback(
    item: NewMemoryItem,
    now: Date,
  ): Promise<{ item: MemoryItem; replaced: MemoryItem[] }>;
  /** The live project item that says the team rejected this finding for a card of this type, or null. */
  rejectedFinding(
    projectId: string,
    findingKey: string,
    next: CardType,
    now: Date,
  ): Promise<MemoryItem | null>;
}

type Db = ReturnType<typeof getDb>;
type Row = typeof agentMemoryItems.$inferSelect;

export function createDrizzleMemoryStore(db: Db): MemoryStore {
  return {
    async list(projectId, userId, now) {
      const rows = await db
        .select()
        .from(agentMemoryItems)
        .where(
          and(
            eq(agentMemoryItems.projectId, projectId),
            live(now),
            userId === null
              ? eq(agentMemoryItems.scope, "project")
              : or(
                  eq(agentMemoryItems.scope, "project"),
                  and(eq(agentMemoryItems.scope, "user"), eq(agentMemoryItems.userId, userId)),
                ),
          ),
        )
        .orderBy(desc(agentMemoryItems.createdAt));
      return withCards(db, rows);
    },

    async get(id) {
      const rows = await db.select().from(agentMemoryItems).where(eq(agentMemoryItems.id, id));
      return (await withCards(db, rows))[0] ?? null;
    },

    async create(item, now) {
      const [row] = await db
        .insert(agentMemoryItems)
        .values({ ...item, createdAt: now, updatedAt: now })
        .returning();
      return (await withCards(db, [row as Row]))[0] as MemoryItem;
    },

    async update(id, change, now) {
      const [row] = await db
        .update(agentMemoryItems)
        .set({ ...change, updatedAt: now })
        .where(eq(agentMemoryItems.id, id))
        .returning();
      return row ? ((await withCards(db, [row]))[0] ?? null) : null;
    },

    async remove(id) {
      const removed = await db
        .delete(agentMemoryItems)
        .where(eq(agentMemoryItems.id, id))
        .returning({ id: agentMemoryItems.id });
      return removed.length > 0;
    },

    recordFeedback: (item, now) =>
      db.transaction(async (tx) => {
        const db = tx as unknown as Db;
        const older = item.findingKey
          ? await tx
              .select()
              .from(agentMemoryItems)
              .where(
                and(
                  eq(agentMemoryItems.projectId, item.projectId),
                  eq(agentMemoryItems.findingKey, item.findingKey),
                  eq(agentMemoryItems.kind, "feedback"),
                  eq(agentMemoryItems.scope, item.scope),
                  item.userId === null
                    ? isNull(agentMemoryItems.userId)
                    : eq(agentMemoryItems.userId, item.userId),
                  live(now),
                ),
              )
              .for("update")
          : [];
        const [row] = await tx
          .insert(agentMemoryItems)
          .values({ ...item, createdAt: now, updatedAt: now })
          .returning();
        const [kept] = (await withCards(db, [row as Row])) as [MemoryItem];
        const replaced = (await withCards(db, older)).filter((old) => sameQuestion(old, kept));
        if (replaced.length > 0) {
          await tx
            .update(agentMemoryItems)
            .set({ expiresAt: now, updatedAt: now })
            .where(
              inArray(
                agentMemoryItems.id,
                replaced.map(({ id }) => id),
              ),
            );
        }
        return {
          item: kept,
          replaced: replaced.map((old) => ({ ...old, expiresAt: now, updatedAt: now })),
        };
      }),

    async rejectedFinding(projectId, findingKey, next, now) {
      const rows = await db
        .select()
        .from(agentMemoryItems)
        .where(
          and(
            eq(agentMemoryItems.projectId, projectId),
            eq(agentMemoryItems.findingKey, findingKey),
            eq(agentMemoryItems.scope, "project"),
            eq(agentMemoryItems.signal, "reject"),
            live(now),
          ),
        )
        .orderBy(desc(agentMemoryItems.createdAt));
      const items = await withCards(db, rows);
      return items.find(({ cardType }) => rejectStops(cardType, next)) ?? null;
    },
  };
}

/** Whether two answers are about the same question of a finding: how to watch it, or how to fix it. */
function sameQuestion(a: MemoryItem, b: MemoryItem): boolean {
  return a.cardType === null || b.cardType === null || watches(a.cardType) === watches(b.cardType);
}

/** The items with what their card says: the thread that each source opens in, and the card's type. */
async function withCards(db: Db, rows: readonly Row[]): Promise<MemoryItem[]> {
  const cardIds = [
    ...new Set(
      rows.flatMap((row) => (row.source === "card" && row.sourceId ? [row.sourceId] : [])),
    ),
  ];
  const cards =
    cardIds.length === 0
      ? new Map<string, never>()
      : new Map(
          (
            await db
              .select({
                id: agentCards.id,
                threadId: agentCards.threadId,
                action: agentCards.action,
              })
              .from(agentCards)
              .where(inArray(agentCards.id, cardIds))
          ).map((card) => [card.id, card]),
        );
  return rows.map((row) => {
    const card = row.source === "card" && row.sourceId ? cards.get(row.sourceId) : undefined;
    return toItem(
      row,
      row.source === "thread" ? row.sourceId : (card?.threadId ?? null),
      card ? cardTypeOf(card.action as CardAction | null) : null,
    );
  });
}

function live(now: Date): SQL {
  return or(isNull(agentMemoryItems.expiresAt), gt(agentMemoryItems.expiresAt, now)) as SQL;
}

function toItem(row: Row, sourceThreadId: string | null, cardType: CardType | null): MemoryItem {
  return {
    id: row.id,
    projectId: row.projectId,
    organizationId: row.organizationId,
    scope: row.scope as MemoryScope,
    userId: row.userId,
    kind: row.kind as MemoryKind,
    content: row.content,
    source: row.source as MemorySource,
    sourceId: row.sourceId,
    sourceThreadId,
    findingKey: row.findingKey,
    signal: row.signal as MemorySignal | null,
    cardType,
    confidence: row.confidence,
    authorId: row.authorId,
    authorName: row.authorName,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
