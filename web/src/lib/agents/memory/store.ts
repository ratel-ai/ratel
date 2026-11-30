import { and, desc, eq, gt, inArray, isNull, or, type SQL } from "drizzle-orm";
import { agentCards, agentMemoryItems } from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";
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
 * transaction: a member's new answer to a finding wins over the older one. Each item names the
 * thread its source opens in (`sourceThreadId`): its own thread, or the thread of its card.
 */

export type MemoryChange = { content?: string; expiresAt?: Date | null };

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
  /** The live project item that says the team rejected this finding, or null. */
  rejectedFinding(projectId: string, findingKey: string, now: Date): Promise<MemoryItem | null>;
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
      return withThreads(db, rows);
    },

    async get(id) {
      const rows = await db.select().from(agentMemoryItems).where(eq(agentMemoryItems.id, id));
      return (await withThreads(db, rows))[0] ?? null;
    },

    async create(item, now) {
      const [row] = await db
        .insert(agentMemoryItems)
        .values({ ...item, createdAt: now, updatedAt: now })
        .returning();
      return (await withThreads(db, [row as Row]))[0] as MemoryItem;
    },

    async update(id, change, now) {
      const [row] = await db
        .update(agentMemoryItems)
        .set({ ...change, updatedAt: now })
        .where(eq(agentMemoryItems.id, id))
        .returning();
      return row ? ((await withThreads(db, [row]))[0] ?? null) : null;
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
        const replaced = item.findingKey
          ? await tx
              .update(agentMemoryItems)
              .set({ expiresAt: now, updatedAt: now })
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
              .returning()
          : [];
        const [row] = await tx
          .insert(agentMemoryItems)
          .values({ ...item, createdAt: now, updatedAt: now })
          .returning();
        const [kept] = await withThreads(tx as unknown as Db, [row as Row]);
        return {
          item: kept as MemoryItem,
          replaced: await withThreads(tx as unknown as Db, replaced),
        };
      }),

    async rejectedFinding(projectId, findingKey, now) {
      const [row] = await db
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
        .orderBy(desc(agentMemoryItems.createdAt))
        .limit(1);
      return row ? ((await withThreads(db, [row]))[0] ?? null) : null;
    },
  };
}

/** The items with the thread each source opens in: a card's thread is read from its card. */
async function withThreads(db: Db, rows: readonly Row[]): Promise<MemoryItem[]> {
  const cardIds = [
    ...new Set(
      rows.flatMap((row) => (row.source === "card" && row.sourceId ? [row.sourceId] : [])),
    ),
  ];
  const cardThreads =
    cardIds.length === 0
      ? new Map<string, string>()
      : new Map(
          (
            await db
              .select({ id: agentCards.id, threadId: agentCards.threadId })
              .from(agentCards)
              .where(inArray(agentCards.id, cardIds))
          ).map((card) => [card.id, card.threadId]),
        );
  return rows.map((row) =>
    toItem(
      row,
      row.source === "thread"
        ? row.sourceId
        : row.source === "card" && row.sourceId
          ? (cardThreads.get(row.sourceId) ?? null)
          : null,
    ),
  );
}

function live(now: Date): SQL {
  return or(isNull(agentMemoryItems.expiresAt), gt(agentMemoryItems.expiresAt, now)) as SQL;
}

function toItem(row: Row, sourceThreadId: string | null): MemoryItem {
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
    confidence: row.confidence,
    authorId: row.authorId,
    authorName: row.authorName,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
