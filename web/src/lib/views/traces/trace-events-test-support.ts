import { asc, inArray } from "drizzle-orm";
import { traceEventHits, traceEvents } from "@/lib/ingest/trace-events/schema";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import type { getDb } from "@/lib/platform/db/client";

/**
 * Tests only: copies the `trace_events` rows (with their hits) a test seeded in Postgres to the
 * test process's ClickHouse, which the readers read. For the tests whose Postgres tables still
 * reference `trace_events` by a foreign key (`intent_cluster_assignments`), so the Postgres row
 * has to stay until the table goes (RTL-2282).
 */
export async function copyTraceEventsToClickHouse(
  db: Pick<ReturnType<typeof getDb>, "select">,
  projectIds: readonly string[],
): Promise<void> {
  if (projectIds.length === 0) return;
  const events = await db
    .select()
    .from(traceEvents)
    .where(inArray(traceEvents.projectId, [...projectIds]));
  if (events.length === 0) return;
  const hits = await db
    .select()
    .from(traceEventHits)
    .where(
      inArray(
        traceEventHits.traceEventId,
        events.map((event) => event.id),
      ),
    )
    .orderBy(asc(traceEventHits.rank));
  await seedTraceEvents(
    events.map((event) => ({
      ...event,
      hits: hits.filter((hit) => hit.traceEventId === event.id),
    })),
  );
}
