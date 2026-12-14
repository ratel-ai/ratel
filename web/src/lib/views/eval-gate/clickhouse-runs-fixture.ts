import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import type { EvalDb } from "./runs";

/**
 * The runs of the parity tests of the eval-gate and scorer reads of trace events (RTL-2267), in
 * Postgres and, through the backfill, in ClickHouse. Task `task-a`:
 * - run 1 (closed): a search (trace `trace-a`, "find a hotel") then a `book` call;
 * - run 2 (open): a search on `trace-b`;
 * - run 3 (closed) and run 4 (open): a search each on `trace-c`;
 * - run 5 (closed): an OTLP run keyed on `trace-d`, with a search event on no trace.
 */

export const ORG = "22222222-2222-4222-8222-222222222222";
export const PROJECT = "11111111-1111-4111-8111-111111111111";
export const TASK = "task-a";
export const NOW = new Date("2026-11-04T00:00:00Z");
const AT = "2026-11-02T09:00:00Z";

export const runId = (n: number) => `33333333-3333-4333-8333-33333333333${n}`;
const eventId = (n: number) => `44444444-4444-4444-8444-44444444444${n}`;

export interface RunsFixture {
  client: PGlite;
  db: EvalDb;
  ch: RqlTestClickHouse;
  close(): Promise<void>;
}

export async function runsFixture(): Promise<RunsFixture> {
  const client = await createMigratedPGlite();
  const db = drizzle(client, { schema }) as unknown as EvalDb;
  const turn = (n: number, status: string, key: string) =>
    `('${runId(n)}', '${PROJECT}', 's-${n}', '${key}', '${key.split(":")[0]}', '${key.startsWith("otlp") ? "otlp" : "runtime"}', '${status}', '2026-11-02T09:0${n}:00Z', '2026-11-02T09:0${n}:30Z', '${AT}', '${TASK}')`;
  const step = (run: number, ordinal: number, event: number, kind: string, target = "") =>
    `('${runId(run)}', '${PROJECT}', ${ordinal}, '${kind}', '${kind === "search" ? "search" : "invoke_end"}', '${eventId(event)}', '2026-11-02T09:0${run}:0${ordinal}Z', '${AT}', ${target ? `'tool', '${target}', 'ok'` : "null, null, null"})`;
  const event = (n: number, type: string, trace: string | null, query: string | null) =>
    `('${eventId(n)}', '${PROJECT}', '${type}', 'c${n}', ${trace ? `'${trace}'` : "null"}, ${query ? `'${query}'` : "null"}, '2026-11-02T09:00:0${n}Z', '${AT}', '{}', 'runtime')`;
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
    insert into trace_events (id, project_id, type, client_event_id, trace_id, query, occurred_at, received_at, payload, ingest_source) values
      ${event(1, "search", "trace-a", "find a hotel")},
      ${event(2, "invoke_end", "trace-a", null)},
      ${event(3, "search", "trace-b", "cancel it")},
      ${event(4, "search", "trace-c", "first")},
      ${event(5, "search", "trace-c", "again")},
      ${event(6, "search", null, "no trace")};
    insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at, workflow_id) values
      ${turn(1, "closed", "declared:1")}, ${turn(2, "open", "declared:2")}, ${turn(3, "closed", "declared:3")},
      ${turn(4, "open", "declared:4")}, ${turn(5, "closed", "otlp:trace-d")};
    insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id, occurred_at, received_at, target_type, target_id, outcome) values
      ${step(1, 1, 1, "search")}, ${step(1, 2, 2, "invoke", "book")}, ${step(2, 1, 3, "search")},
      ${step(3, 1, 4, "search")}, ${step(4, 1, 5, "search")}, ${step(5, 1, 6, "search")};
  `);
  const ch = await createRqlTestClickHouse();
  await backfillToClickHouse(ch, db, [PROJECT], NOW.getTime());
  return {
    client,
    db,
    ch,
    async close() {
      await ch.drop();
      await client.close();
    },
  };
}
