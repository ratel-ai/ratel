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

/**
 * The most rows (so ids) one query parameter of a Sessions read holds (RTL-2286). Rows that
 * ClickHouse gives to a Postgres query go as one `jsonb` parameter per chunk of this size, read
 * together with `union all`: a large window sends more parameters, never a larger one.
 */
export const MAX_IDS_PER_PARAM = 1000;

/**
 * Rows as a relation of a Postgres query, with the columns `columns` (as `jsonb_to_recordset`
 * names them, e.g. `x(trace_id text, cost numeric)`): one parameter per chunk of
 * {@link MAX_IDS_PER_PARAM} rows. No row gives one empty parameter.
 */
export function jsonRowsRelation(
  rows: readonly unknown[],
  columns: string,
  select: SQL = sql`*`,
): SQL {
  const parts: SQL[] = [];
  for (let i = 0; i === 0 || i < rows.length; i += MAX_IDS_PER_PARAM) {
    const chunk = JSON.stringify(rows.slice(i, i + MAX_IDS_PER_PARAM));
    parts.push(
      sql`select ${select} from jsonb_to_recordset(${chunk}::jsonb) as ${sql.raw(columns)}`,
    );
  }
  return sql`(${sql.join(parts, sql` union all `)})`;
}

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
        // Every read joins an event on its trace (`e.trace_id = …`): one without a trace matches
        // nothing, so it is not sent to Postgres.
        ch`SELECT id, trace_id FROM trace_events FINAL
          WHERE project_id = ${projectId} AND trace_id IS NOT NULL
            AND ${where(list.slice(i, i + ID_CHUNK))}`,
      )),
    );
  }
  return out;
}

function relation(
  projectId: string,
  rows: readonly { id: string; trace_id: string | null }[],
): SQL {
  const records = rows.map((row) => ({ id: row.id, trace_id: row.trace_id }));
  return jsonRowsRelation(
    records,
    "v(id uuid, trace_id text)",
    sql`${projectId}::uuid as project_id, v.*`,
  );
}

function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return ((result as { rows?: T[] }).rows ?? []) as T[];
}
