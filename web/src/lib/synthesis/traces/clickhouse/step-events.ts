import type { ClickHouseClient } from "@clickhouse/client";
import { type SQL, sql } from "drizzle-orm";
import { type ChSql, ch, chRows } from "@/lib/platform/clickhouse/read-sql";

/**
 * `trace_events` as a FROM item of a Postgres query that joins it with the turn ledger
 * (`trace_turn_steps`, which stays in Postgres), RTL-2268. Without ClickHouse it is the table, so
 * the query is the one Postgres ran before. With ClickHouse it is the events ClickHouse holds for a
 * narrow set (the steps' event ids, or trace ids), as one JSON parameter with the columns
 * `project_id`, `id` and `trace_id`: the joins on `e.id` and `e.trace_id` read it as the table.
 */

const ID_CHUNK = 1000;

export type StepEventsDb = { execute(query: SQL): Promise<unknown> };

/** The events of the ids that `ids` (a Postgres query with a column `id`) gives. */
export async function stepEventsOfIds(
  client: ClickHouseClient | null,
  projectId: string,
  ids: SQL,
  db: StepEventsDb,
): Promise<SQL> {
  if (!client) return sql.raw("trace_events");
  const list = [
    ...new Set(rowsOf<{ id: string }>(await db.execute(ids)).map((row) => String(row.id))),
  ];
  return relation(projectId, await read(client, projectId, list, (chunk) => ch`id IN ${chunk}`));
}

/** The events of these traces. */
export async function stepEventsOfTraces(
  client: ClickHouseClient | null,
  projectId: string,
  traceIds: readonly string[],
): Promise<SQL> {
  if (!client) return sql.raw("trace_events");
  return relation(
    projectId,
    await read(client, projectId, [...new Set(traceIds)], (chunk) => ch`trace_id IN ${chunk}`),
  );
}

async function read(
  client: ClickHouseClient,
  projectId: string,
  list: readonly string[],
  where: (chunk: string[]) => ChSql,
): Promise<{ id: string; trace_id: string | null }[]> {
  const out: { id: string; trace_id: string | null }[] = [];
  for (let i = 0; i < list.length; i += ID_CHUNK) {
    out.push(
      ...(await chRows<{ id: string; trace_id: string | null }>(
        client,
        ch`SELECT id, trace_id FROM trace_events FINAL
          WHERE project_id = ${projectId} AND ${where(list.slice(i, i + ID_CHUNK))}`,
      )),
    );
  }
  return out;
}

function relation(
  projectId: string,
  rows: readonly { id: string; trace_id: string | null }[],
): SQL {
  const records = rows.map((row) => ({
    project_id: projectId,
    id: row.id,
    trace_id: row.trace_id,
  }));
  return sql`(select * from jsonb_to_recordset(${JSON.stringify(records)}::jsonb)
    as v(project_id uuid, id uuid, trace_id text))`;
}

function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return ((result as { rows?: T[] }).rows ?? []) as T[];
}
