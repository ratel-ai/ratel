import { sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";

export type QuietDb = Pick<ReturnType<typeof getDb>, "execute">;

const CHUNK = 500;

/**
 * Of these turns (`trace_turns.id`), the ones that are their session's last
 * turn, in a session with no event received since `quietBefore`: the person
 * sent nothing after them for longer than the session idle time. Ids only.
 */
export async function loadQuietLastTurns(
  projectId: string,
  turnIds: readonly string[],
  quietBefore: Date,
  db: QuietDb = getDb(),
): Promise<Set<string>> {
  const out = new Set<string>();
  const ids = [...new Set(turnIds)];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const result = await db.execute(sql`
      select t.id::text as id
        from trace_turns t
       where t.project_id = ${projectId}::uuid
         and t.id in (${sql.join(
           chunk.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})
         and not exists (
           select 1 from trace_turns n
            where n.project_id = t.project_id and n.session_id = t.session_id
              and (n.started_at > t.started_at
                   or (n.started_at = t.started_at and n.id > t.id)
                   or n.last_received_at >= ${quietBefore.toISOString()}::timestamptz)
         )
    `);
    // `execute` gives `{ rows }` on both drivers (node-postgres and PGlite).
    const rows = ((result as { rows?: unknown[] }).rows ?? result) as Array<{ id: string }>;
    for (const row of rows) out.add(row.id);
  }
  return out;
}
