import { and, eq, isNull } from "drizzle-orm";
import { agentCardSlackMessages, agentSlackChannels } from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert" | "update" | "delete">;

/** The project's one channel for cards (D25). */
export type CardChannel = { channelId: string; channelName: string };

/** Where a card's message is: `ts` is null while its post is under way. */
export type CardMessageRef = { teamId: string; channelId: string; ts: string | null };

export interface SlackCardStore {
  channel(projectId: string): Promise<CardChannel | null>;
  setChannel(input: {
    projectId: string;
    organizationId: string;
    channel: CardChannel;
    actor: string;
  }): Promise<void>;
  clearChannel(projectId: string): Promise<void>;
  message(cardId: string): Promise<CardMessageRef | null>;
  /** Takes the card's one post: false when another post took it already. */
  claimPost(input: {
    cardId: string;
    projectId: string;
    teamId: string;
    channelId: string;
  }): Promise<boolean>;
  /** The posted message's `ts`; a failed post gives the claim back. */
  finishPost(cardId: string, ts: string | null): Promise<void>;
}

export function createDrizzleSlackCardStore(db: Db): SlackCardStore {
  return {
    async channel(projectId) {
      const [row] = await db
        .select({
          channelId: agentSlackChannels.channelId,
          channelName: agentSlackChannels.channelName,
        })
        .from(agentSlackChannels)
        .where(eq(agentSlackChannels.projectId, projectId));
      return row ?? null;
    },
    async setChannel({ projectId, organizationId, channel, actor }) {
      const values = { ...channel, setBy: actor, updatedAt: new Date() };
      await db
        .insert(agentSlackChannels)
        .values({ projectId, organizationId, ...values })
        .onConflictDoUpdate({ target: agentSlackChannels.projectId, set: values });
    },
    async clearChannel(projectId) {
      await db.delete(agentSlackChannels).where(eq(agentSlackChannels.projectId, projectId));
    },
    async message(cardId) {
      const [row] = await db
        .select({
          teamId: agentCardSlackMessages.teamId,
          channelId: agentCardSlackMessages.channelId,
          ts: agentCardSlackMessages.ts,
        })
        .from(agentCardSlackMessages)
        .where(eq(agentCardSlackMessages.cardId, cardId));
      return row ?? null;
    },
    async claimPost(input) {
      const rows = await db
        .insert(agentCardSlackMessages)
        .values(input)
        .onConflictDoNothing()
        .returning({ cardId: agentCardSlackMessages.cardId });
      return rows.length > 0;
    },
    async finishPost(cardId, ts) {
      if (ts) {
        await db
          .update(agentCardSlackMessages)
          .set({ ts, updatedAt: new Date() })
          .where(eq(agentCardSlackMessages.cardId, cardId));
        return;
      }
      await db
        .delete(agentCardSlackMessages)
        .where(and(eq(agentCardSlackMessages.cardId, cardId), isNull(agentCardSlackMessages.ts)));
    },
  };
}
