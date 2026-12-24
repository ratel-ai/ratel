import { and, asc, inArray, lt } from "drizzle-orm";
import { traceEventCommits, traceEventRejects } from "@/lib/ingest/trace-events/schema";
import { getDb } from "@/lib/platform/db/client";
import { notOnHold } from "@/lib/platform/org-hold/sql";

export interface RuntimeEventRetentionOptions {
  now?: Date;
  retentionDays?: number;
}

export type RuntimeEventMaintenanceDb = Pick<ReturnType<typeof getDb>, "select" | "delete">;

const MILLISECONDS_PER_DAY = 86_400_000;
/** Raw runtime-event retention (the ClickHouse retention, `clickhouse-write.ts`). Also the window
 * the intent-graph fold seeds from on its first run for a project, since older evidence is gone. */
export const RUNTIME_EVENT_RETENTION_DAYS = 30;
export const RUNTIME_EVENT_REJECT_RETENTION_DAYS = 7;
const PRUNE_BATCH_SIZE = 5_000;

/** Delete one bounded batch of expired reject metadata by receipt time. */
export async function pruneExpiredRuntimeEventRejects(
  options: RuntimeEventRetentionOptions = {},
  db: RuntimeEventMaintenanceDb = getDb(),
): Promise<number> {
  const cutoff = retentionCutoff(options, RUNTIME_EVENT_REJECT_RETENTION_DAYS);
  const expiredIds = db
    .select({ id: traceEventRejects.id })
    .from(traceEventRejects)
    .where(and(lt(traceEventRejects.receivedAt, cutoff), notOnHold(traceEventRejects.projectId)))
    .orderBy(asc(traceEventRejects.receivedAt), asc(traceEventRejects.id))
    .limit(PRUNE_BATCH_SIZE);
  const deleted = await db
    .delete(traceEventRejects)
    .where(inArray(traceEventRejects.id, expiredIds))
    .returning({ id: traceEventRejects.id });
  return deleted.length;
}

/**
 * Delete one bounded batch of `trace_event_commits` rows older than the events' retention: a
 * retry comes long before, and `clickhouse-only.ts` takes a stamp older than the oldest row as
 * committed. Not held back by an org hold: it deletes no telemetry.
 */
export async function pruneExpiredTraceEventCommits(
  options: RuntimeEventRetentionOptions = {},
  db: RuntimeEventMaintenanceDb = getDb(),
): Promise<number> {
  const cutoff = retentionCutoff(options, RUNTIME_EVENT_RETENTION_DAYS);
  const expired = db
    .select({ stamp: traceEventCommits.writeStamp })
    .from(traceEventCommits)
    .where(lt(traceEventCommits.committedAt, cutoff))
    .orderBy(asc(traceEventCommits.committedAt))
    .limit(PRUNE_BATCH_SIZE);
  const deleted = await db
    .delete(traceEventCommits)
    .where(
      and(
        lt(traceEventCommits.committedAt, cutoff),
        inArray(traceEventCommits.writeStamp, expired),
      ),
    )
    .returning({ stamp: traceEventCommits.writeStamp });
  return deleted.length;
}

function retentionCutoff(options: RuntimeEventRetentionOptions, defaultDays: number): Date {
  const configuredDays = options.retentionDays;
  const days =
    configuredDays !== undefined && Number.isInteger(configuredDays) && configuredDays > 0
      ? configuredDays
      : defaultDays;
  return new Date((options.now?.getTime() ?? Date.now()) - days * MILLISECONDS_PER_DAY);
}
