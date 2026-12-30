import { and, asc, eq, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { notOnHold } from "@/lib/platform/org-hold/sql";
import { projects } from "@/lib/platform/projects/schema";
import { CLAIM_MS, EXPIRE_MS, EXPIRED, MAX_ATTEMPTS } from "@/lib/views/alerts/deliver";
import {
  type SealedDestination,
  sealedDestinationsOfProject,
} from "@/lib/views/alerts/destinations";
import { alertNotices } from "@/lib/views/alerts/schema";
import { postTo } from "@/lib/views/alerts/slack";
import { slackProjectMessage } from "@/lib/views/alerts/slack-message";
import type { PostResult } from "@/lib/views/alerts/webhook-post";
import { deploymentOrigin } from "@/lib/views/slack/app";

/**
 * A message of another part of Ratel to the people of a project, at each destination of its alerts.
 * The alerts step sends it, with the tries and the expiry of an alert. A project with no destination
 * gets none: the page of the sender says the same.
 */

type Db = ReturnType<typeof getDb>;

export type ProjectNotice = {
  projectId: string;
  /** The sender's own name of the message: a second one with it is not sent. */
  key: string;
  title: string;
  text: string;
  /** Where it leads, on this deployment: `/project/…`. */
  path: string;
};

const BATCH = 50;
const logger = getLogger("alerts/notices");

export async function addNotice(notice: ProjectNotice, db: Db = getDb()): Promise<void> {
  await db.insert(alertNotices).values(notice).onConflictDoNothing();
}

export type NoticeDeps = {
  destinations: (projectId: string) => Promise<SealedDestination[]>;
  post: (destination: SealedDestination, message: { text: string }) => Promise<PostResult>;
  baseUrl: () => string;
  now: () => Date;
};

const liveDeps: NoticeDeps = {
  destinations: (projectId) => sealedDestinationsOfProject(projectId),
  post: (destination, message) => postTo(destination, message),
  baseUrl: deploymentOrigin,
  now: () => new Date(),
};

/** Sends the pending messages, the oldest first. Returns how many arrived everywhere. */
export async function deliverNotices(
  deps: NoticeDeps = liveDeps,
  db: Db = getDb(),
): Promise<number> {
  const now = deps.now();
  const claimable = and(
    eq(alertNotices.delivery, "pending"),
    or(
      isNull(alertNotices.claimedAt),
      lt(alertNotices.claimedAt, new Date(now.getTime() - CLAIM_MS)),
    ),
  );
  await db
    .update(alertNotices)
    .set({ delivery: "failed", claimedAt: null, error: EXPIRED })
    .where(and(claimable, lt(alertNotices.at, new Date(now.getTime() - EXPIRE_MS))));
  const seen: string[] = [];
  let sent = 0;
  while (seen.length < BATCH) {
    const [next] = await db
      .select({ id: alertNotices.id, projectName: projects.name })
      .from(alertNotices)
      .innerJoin(projects, eq(projects.id, alertNotices.projectId))
      .where(
        and(
          claimable,
          notOnHold(alertNotices.projectId),
          seen.length > 0 ? notInArray(alertNotices.id, seen) : undefined,
        ),
      )
      .orderBy(asc(alertNotices.at), asc(alertNotices.id))
      .limit(1);
    if (!next) break;
    seen.push(next.id);
    // Claimed with its try counted before it is sent: two ticks never send the same one.
    const [notice] = await db
      .update(alertNotices)
      .set({ claimedAt: now, attempts: sql`${alertNotices.attempts} + 1` })
      .where(and(eq(alertNotices.id, next.id), claimable))
      .returning();
    if (!notice) continue;
    const { sentTo, error } = await sendTo(notice, next.projectName, deps);
    const delivery =
      error === null ? "sent" : notice.attempts >= MAX_ATTEMPTS ? "failed" : "pending";
    await db
      .update(alertNotices)
      .set({ delivery, claimedAt: null, sentTo, error })
      .where(eq(alertNotices.id, notice.id));
    if (delivery === "sent") sent += 1;
  }
  return sent;
}

async function sendTo(
  notice: typeof alertNotices.$inferSelect,
  projectName: string,
  deps: NoticeDeps,
): Promise<{ sentTo: string[]; error: string | null }> {
  const sentTo = [...notice.sentTo];
  const errors: string[] = [];
  try {
    const message = slackProjectMessage({ ...notice, projectName }, deps.baseUrl());
    for (const destination of await deps.destinations(notice.projectId)) {
      if (sentTo.includes(destination.id)) continue;
      const result = await deps.post(destination, message);
      if (result.ok) sentTo.push(destination.id);
      else errors.push(`${destination.name}: ${result.error}`);
    }
  } catch (err) {
    // The type only: a message can repeat what was sent, or where to.
    const error = err instanceof Error ? err.name : "unknown";
    logger.error({ error, notice_id: notice.id }, "project notice failed");
    errors.push("The message could not be sent.");
  }
  return { sentTo, error: errors.length > 0 ? errors.join(" ") : null };
}
