import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { agentEvents } from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";
import type { AgentEvent, AgentEventInput, EventProject } from "./types";

/**
 * The event outbox (spec 5.2) over Postgres. `record` writes each event once: the unique
 * (project, dedupe key) index drops an event that is already there. Readers follow `seq`.
 */

/** How long the outbox keeps an event. */
export const EVENT_RETENTION_DAYS = 30;
const PRUNE_LIMIT = 5_000;

export interface EventStore {
  /** Write the events; one already in the outbox is skipped. Returns how many were new. */
  record(events: readonly AgentEventInput[]): Promise<number>;
  /** The project's events after `afterSeq`, oldest first. */
  listAfter(projectId: string, afterSeq: number, limit: number): Promise<AgentEvent[]>;
  /** Delete one batch of events older than the retention. */
  prune(now: Date): Promise<number>;
  /** Every project with its organization, for the collect to keep those with the flag on. */
  projects(): Promise<EventProject[]>;
}

type Db = ReturnType<typeof getDb>;
const INSERT_BATCH = 500;

export function createDrizzleEventStore(db: Db): EventStore {
  return {
    async record(events) {
      let written = 0;
      for (let i = 0; i < events.length; i += INSERT_BATCH) {
        const rows = await db
          .insert(agentEvents)
          .values(events.slice(i, i + INSERT_BATCH).map((event) => ({ ...event })))
          .onConflictDoNothing({ target: [agentEvents.projectId, agentEvents.dedupeKey] })
          .returning({ id: agentEvents.id });
        written += rows.length;
      }
      return written;
    },

    async listAfter(projectId, afterSeq, limit) {
      const rows = await db
        .select()
        .from(agentEvents)
        .where(and(eq(agentEvents.projectId, projectId), gt(agentEvents.seq, afterSeq)))
        .orderBy(asc(agentEvents.seq))
        .limit(limit);
      return rows.map((row) => ({
        id: row.id,
        seq: row.seq,
        projectId: row.projectId,
        organizationId: row.organizationId,
        source: row.source,
        type: row.type,
        occurredAt: row.occurredAt,
        subjects: row.subjects as AgentEvent["subjects"],
        payload: row.payload as AgentEvent["payload"],
        severity: row.severity as AgentEvent["severity"],
        dedupeKey: row.dedupeKey,
        createdAt: row.createdAt,
      }));
    },

    async prune(now) {
      const before = new Date(now.getTime() - EVENT_RETENTION_DAYS * 86_400_000);
      const oldest = db
        .select({ id: agentEvents.id })
        .from(agentEvents)
        .where(sql`${agentEvents.createdAt} < ${before.toISOString()}::timestamptz`)
        .orderBy(asc(agentEvents.createdAt))
        .limit(PRUNE_LIMIT);
      const rows = await db
        .delete(agentEvents)
        .where(inArray(agentEvents.id, oldest))
        .returning({ id: agentEvents.id });
      return rows.length;
    },

    async projects() {
      return db
        .select({ projectId: projects.id, organizationId: projects.organizationId })
        .from(projects);
    },
  };
}
