import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { CardSeverity } from "@/lib/agents/cards/domain";
import { scoreWindowsCh } from "@/lib/agents/clickhouse-reads";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import { traceScorers, traceScores } from "@/lib/views/scorers/schema";
import type { AgentEventInput, EventSource } from "../types";
import { closedWindows, WINDOW_MS } from "../windows";

/** Inlined, not bound: the select and the group by must be the same expression. */
const WINDOW_SECONDS = sql.raw(String(WINDOW_MS / 1000));

/**
 * Scorers as events: one `scorer.window` event per scorer and closed window with scores, never
 * one per trace. A window holds the scores written in it (`scored_at`), so a window, once
 * closed, does not change. The payload has the count, the passes and fails, the pass rate and
 * the mean value.
 */

type Db = ReturnType<typeof getDb>;

export function scorersEventSource(db: () => Db): EventSource {
  return {
    name: "scorers",
    async collect({ projects, since, now }) {
      const windows = closedWindows(since, now);
      if (projects.length === 0 || windows.length === 0) return [];
      const organizationOf = new Map(projects.map((p) => [p.projectId, p.organizationId]));
      const from = windows[0].start;
      const to = windows[windows.length - 1].end;
      const bucket = sql<Date>`to_timestamp(floor(extract(epoch from ${traceScores.scoredAt}) / ${WINDOW_SECONDS}) * ${WINDOW_SECONDS})`;
      const client = await telemetryReadClient();
      const rows = client
        ? await scoresFromClickHouse(client, [...organizationOf.keys()], from, to, db())
        : await db()
            .select({
              projectId: traceScores.projectId,
              scorerId: traceScores.scorerId,
              name: traceScorers.name,
              windowStart: bucket,
              count: sql<number>`count(*)::int`,
              passed: sql<number>`count(*) filter (where ${traceScores.passed})::int`,
              failed: sql<number>`count(*) filter (where not ${traceScores.passed})::int`,
              mean: sql<number>`avg(${traceScores.value})::float8`,
            })
            .from(traceScores)
            .innerJoin(traceScorers, eq(traceScorers.id, traceScores.scorerId))
            .where(
              and(
                inArray(traceScores.projectId, [...organizationOf.keys()]),
                gte(traceScores.scoredAt, from),
                lt(traceScores.scoredAt, to),
              ),
            )
            .groupBy(traceScores.projectId, traceScores.scorerId, traceScorers.name, bucket);
      return rows.map((row): AgentEventInput => {
        const start = new Date(row.windowStart);
        const graded = row.passed + row.failed;
        const passRate = graded > 0 ? row.passed / graded : null;
        return {
          projectId: row.projectId,
          organizationId: organizationOf.get(row.projectId) ?? "",
          source: "scorers",
          type: "scorer.window",
          occurredAt: new Date(start.getTime() + WINDOW_MS),
          subjects: [{ kind: "scorer", id: row.scorerId, name: row.name }],
          payload: {
            windowStart: start.toISOString(),
            windowMinutes: WINDOW_MS / 60_000,
            count: row.count,
            passed: row.passed,
            failed: row.failed,
            passRate,
            mean: row.mean,
          },
          severity: passRateSeverity(passRate),
          dedupeKey: `scorer:${row.scorerId}:${start.toISOString()}`,
        };
      });
    },
  };
}

/**
 * The windows of scores on ClickHouse (ADR-0025), with each scorer's name from Postgres: a score
 * whose scorer is gone is left out, as the Postgres join leaves it out.
 */
async function scoresFromClickHouse(
  client: NonNullable<Awaited<ReturnType<typeof telemetryReadClient>>>,
  projectIds: readonly string[],
  from: Date,
  to: Date,
  db: Db,
) {
  const windows = await scoreWindowsCh(client, projectIds, from, to, WINDOW_MS);
  const ids = [...new Set(windows.map((row) => row.scorerId))];
  if (ids.length === 0) return [];
  const names = new Map(
    (
      await db
        .select({ id: traceScorers.id, name: traceScorers.name })
        .from(traceScorers)
        .where(inArray(traceScorers.id, ids))
    ).map((row) => [row.id, row.name]),
  );
  return windows.flatMap((row) => {
    const name = names.get(row.scorerId);
    return name === undefined ? [] : [{ ...row, name }];
  });
}

/** A hint from the pass rate: lower is worse. A numeric judge has none. */
function passRateSeverity(passRate: number | null): CardSeverity {
  if (passRate === null) return "info";
  if (passRate < 0.5) return "high";
  if (passRate < 0.8) return "medium";
  if (passRate < 0.95) return "low";
  return "info";
}
