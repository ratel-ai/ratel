import { eq } from "drizzle-orm";
import { agentUserSlackDms } from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";
import type { UserSlackDmStore } from "./dm";

/** Each user's DM with the bot (`agent_user_slack_dms`, migration 0107). */
export function createDrizzleUserSlackDmStore(db: ReturnType<typeof getDb>): UserSlackDmStore {
  return {
    async get(userId) {
      const [row] = await db
        .select()
        .from(agentUserSlackDms)
        .where(eq(agentUserSlackDms.userId, userId));
      return row
        ? {
            userId: row.userId,
            organizationId: row.organizationId,
            teamId: row.teamId,
            slackUserId: row.slackUserId,
            channelId: row.channelId,
            threadId: row.threadId,
          }
        : null;
    },
    async save(dm) {
      const now = new Date();
      await db
        .insert(agentUserSlackDms)
        .values({ ...dm, updatedAt: now })
        .onConflictDoUpdate({
          target: agentUserSlackDms.userId,
          set: {
            organizationId: dm.organizationId,
            teamId: dm.teamId,
            slackUserId: dm.slackUserId,
            channelId: dm.channelId,
            threadId: dm.threadId,
            updatedAt: now,
          },
        });
    },
  };
}
