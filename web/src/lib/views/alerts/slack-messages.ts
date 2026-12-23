import { eq } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { alertSlackMessages } from "@/lib/views/alerts/schema";

/**
 * The messages the Slack app posted for an alert event (`alert_slack_messages`): where each one
 * is, so a reply goes in its thread. Written once a post arrived; a second write of the same
 * message keeps the first.
 */

type Db = Pick<ReturnType<typeof getDb>, "insert" | "select">;

/** A message the app posted at one channel destination. */
export interface AlertSlackMessage {
  eventId: string;
  destinationId: string;
  organizationId: string;
  teamId: string;
  channelId: string;
  ts: string;
}

export async function recordSlackMessage(message: AlertSlackMessage, db: Db = getDb()) {
  await db.insert(alertSlackMessages).values(message).onConflictDoNothing();
}

/** The app's messages of one event, one per channel destination that has it. */
export async function slackMessagesOf(eventId: string, db: Db = getDb()) {
  return db
    .select({
      eventId: alertSlackMessages.eventId,
      destinationId: alertSlackMessages.destinationId,
      organizationId: alertSlackMessages.organizationId,
      teamId: alertSlackMessages.teamId,
      channelId: alertSlackMessages.channelId,
      ts: alertSlackMessages.ts,
    })
    .from(alertSlackMessages)
    .where(eq(alertSlackMessages.eventId, eventId))
    .orderBy(alertSlackMessages.createdAt, alertSlackMessages.destinationId);
}
