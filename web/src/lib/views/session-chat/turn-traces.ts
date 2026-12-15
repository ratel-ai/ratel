import { and, eq, inArray } from "drizzle-orm";
import { readTraceEvents } from "@/lib/ingest/trace-events/clickhouse-read";
import { traceTurnSteps, traceTurns } from "@/lib/ledger/schema";
import { ch, chRows, fromChDateTime } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import type { ReplayDb } from "@/lib/views/session-replay/load";

/**
 * The runs (traces) behind each turn, for the session replay's Trace view
 * (RC-314). An OTLP turn is its `otlp:<trace id>` run; a runtime-lane turn has
 * the runs its steps' events carry (those events are pruned after 30 days).
 * Only runs with spans in the project count, earliest top-level span first.
 */

const OTLP_KEY = "otlp:";

/** Each turn's runs, in time order; a turn with none maps to `[]`. */
export async function loadTurnTraceIds(
  projectId: string,
  turnIds: readonly string[],
  db: ReplayDb = getDb(),
): Promise<Map<string, string[]>> {
  const ids = [...new Set(turnIds)];
  if (ids.length === 0) return new Map();
  const turns = await db
    .select({ id: traceTurns.id, turnKey: traceTurns.turnKey })
    .from(traceTurns)
    .where(and(eq(traceTurns.projectId, projectId), inArray(traceTurns.id, ids)));
  const candidates = new Map<string, Set<string>>(ids.map((id) => [id, new Set()]));
  for (const turn of turns)
    if (turn.turnKey.startsWith(OTLP_KEY))
      candidates.get(turn.id)?.add(turn.turnKey.slice(OTLP_KEY.length));
  const steps = turns.length
    ? await db
        .select({ turnId: traceTurnSteps.turnId, eventId: traceTurnSteps.traceEventId })
        .from(traceTurnSteps)
        .where(
          and(
            eq(traceTurnSteps.projectId, projectId),
            inArray(
              traceTurnSteps.turnId,
              turns.map((turn) => turn.id),
            ),
          ),
        )
    : [];
  const traceOf = new Map(
    (
      await readTraceEvents(db, projectId, { ids: steps.map((step) => step.eventId) }, [
        "id",
        "traceId",
      ])
    ).map((event) => [event.id, event.traceId]),
  );
  for (const step of steps) {
    const traceId = traceOf.get(step.eventId);
    if (traceId) candidates.get(step.turnId)?.add(traceId);
  }

  const all = [...new Set([...candidates.values()].flatMap((set) => [...set]))];
  const starts = all.length
    ? (
        await chRows<{ traceId: string; started: string }>(
          await telemetryReadClient(),
          ch`SELECT trace_id AS traceId, toString(min(started_at)) AS started FROM spans FINAL
            WHERE project_id = ${projectId} AND trace_id IN ${all} AND parent_span_id IS NULL
            GROUP BY trace_id`,
        )
      ).map(({ traceId, started }) => ({ traceId, startedAt: fromChDateTime(started) }))
    : [];
  const startOf = new Map(starts.map((row) => [row.traceId, row.startedAt.getTime()]));
  return new Map(
    [...candidates].map(([turnId, traces]) => [
      turnId,
      [...traces]
        .filter((id) => startOf.has(id))
        .sort((a, b) => (startOf.get(a) ?? 0) - (startOf.get(b) ?? 0) || (a < b ? -1 : 1)),
    ]),
  );
}
