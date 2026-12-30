import { type ChSql, ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";

/**
 * How the cases read the seeded data for their expected facts: plain SQL on the stored spans, not
 * the tools of the agent. So a wrong tool shows as a failed case of the scripted model.
 */

const DAY_MS = 86_400_000;

export type EvalData = {
  projectId: string;
  /** The time of the run, on the clock of the image. */
  now: Date;
  /** The start of a window that ends now. */
  since(days: number): Date;
  /** The start of a UTC day: 0 is today, 1 is yesterday. */
  dayStart(daysAgo: number): Date;
  rows<T>(query: ChSql): Promise<T[]>;
  /** The one row of an aggregate query, with each value as a number. */
  numbers<K extends string>(query: ChSql): Promise<Record<K, number>>;
};

export async function evalData(now = new Date()): Promise<EvalData> {
  const [project] = await getDb().select().from(projects).orderBy(projects.createdAt).limit(1);
  if (!project) throw new Error("The database has no project: build the image again.");
  const client = await telemetryReadClient();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const rows = <T>(query: ChSql) => chRows<T>(client, query);
  return {
    projectId: project.id,
    now,
    since: (days) => new Date(now.getTime() - days * DAY_MS),
    dayStart: (daysAgo) => new Date(today - daysAgo * DAY_MS),
    rows,
    async numbers(query) {
      const [row] = await rows<Record<string, unknown>>(query);
      return Object.fromEntries(
        Object.entries(row ?? {}).map(([key, value]) => [key, Number(value)]),
      ) as never;
    },
  };
}

/** The spans of the project that started in [from, to). */
export function spans(data: EvalData, from: Date, to: Date = data.now): ChSql {
  return ch`(SELECT *, is_error FROM spans FINAL WHERE project_id = ${data.projectId} AND is_deleted = 0
    AND started_at >= ${from} AND started_at < ${to})`;
}
