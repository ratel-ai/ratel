import { sql } from "drizzle-orm";
import { onlyClient } from "@/lib/platform/clickhouse/only";
import { ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import type { getDb } from "@/lib/platform/db/client";
import { onClickHouseStage } from "@/lib/synthesis/traces/clickhouse-stage";

/**
 * The erase of one trace property's stored values (RTL-395): the key comes out of every span and
 * trace summary of the project, in bounded batches. The key name stays in `trace_property_keys`
 * as detected, and no other project is read or written.
 */

export type PropertyValuesDb = Pick<ReturnType<typeof getDb>, "execute" | "transaction">;

export const ERASE_BATCH_SIZE = 5_000;

/**
 * The traces of the project that hold the key in `spans` or `traces` (ClickHouse), a page at a
 * time, each erased on a stage (`clickhouse-stage.ts`) by {@link eraseStaged}. The stage writes
 * the changed rows as new versions.
 */
export async function erasePropertyValues(
  db: PropertyValuesDb,
  projectId: string,
  name: string,
  batchSize = ERASE_BATCH_SIZE,
): Promise<{ spans: number; traces: number }> {
  const client = await onlyClient();
  const total = { spans: 0, traces: 0 };
  let after = "";
  for (;;) {
    const page = (
      await chRows<{ trace_id: string }>(
        client,
        ch`SELECT DISTINCT trace_id FROM (
            SELECT trace_id FROM spans FINAL
            WHERE project_id = ${projectId} AND is_deleted = 0 AND mapContains(properties, ${name})
            UNION ALL
            SELECT trace_id FROM traces FINAL
            WHERE project_id = ${projectId} AND is_deleted = 0 AND mapContains(properties, ${name}))
          WHERE trace_id > ${after}
          ORDER BY trace_id
          LIMIT ${raw(String(batchSize))}`,
      )
    ).map((row) => row.trace_id);
    const last = page.at(-1);
    if (last === undefined) return total;
    const erased = await onClickHouseStage(
      db,
      page.map((traceId) => ({ projectId, traceId })),
      (staged) => eraseStaged(staged, projectId, name, batchSize),
    );
    total.spans += erased.spans;
    total.traces += erased.traces;
    after = last;
  }
}

/** Takes the key out of the staged spans and summaries. */
async function eraseStaged(
  db: Pick<PropertyValuesDb, "execute">,
  projectId: string,
  name: string,
  batchSize: number,
): Promise<{ spans: number; traces: number }> {
  let spans = 0;
  for (;;) {
    // clickhouse-stage: erasePropertyValues (the stage writes the rows that changed).
    const erased = rowsOf(
      await db.execute(sql`with picked as (
          select id from otel_spans
          where project_id = ${projectId}::uuid and properties ? ${name}
          limit ${batchSize})
        update otel_spans s set properties = nullif(s.properties - ${name}::text, '{}'::jsonb)
        from picked where s.id = picked.id
        returning s.id`),
    ).length;
    spans += erased;
    if (erased < batchSize) break;
  }
  let traces = 0;
  for (;;) {
    // clickhouse-stage: erasePropertyValues (the stage writes the rows that changed).
    const erased = rowsOf(
      await db.execute(sql`with picked as (
          select trace_id from otel_trace_summaries
          where project_id = ${projectId}::uuid and properties ? ${name}
          limit ${batchSize})
        update otel_trace_summaries t set properties = t.properties - ${name}::text
        from picked where t.project_id = ${projectId}::uuid and t.trace_id = picked.trace_id
        returning t.trace_id`),
    ).length;
    traces += erased;
    if (erased < batchSize) break;
  }
  return { spans, traces };
}

function rowsOf(result: unknown): unknown[] {
  return (result as { rows: unknown[] }).rows;
}
