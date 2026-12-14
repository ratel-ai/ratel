import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { telemetryReadStore, withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import {
  type Db,
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { fresh } from "@/lib/readings/trace-signals/signals/test-fixtures";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { loadTurnExample } from "./example";
import { countTextTurns, loadTurnUsage } from "./page-queries";

/**
 * The Sentiment page's reads of trace events give the same answer from ClickHouse as from
 * Postgres (RTL-2267): what each turn's traces cost, the person's messages in the window, and an
 * example turn's next message. Without `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
const BASE = Date.parse("2026-09-01T09:00:00Z");
const WINDOW = { from: new Date(BASE - 3_600_000), to: new Date(BASE + 3_600_000) };
let client: PGlite;
let db: Db;
let ch: RqlTestClickHouse;
let restore: () => Promise<void>;
let turns: Map<string, string>;

before(async () => {
  if (skip) return;
  ({ client, db } = await setupDb());
  await seedLedger(client, db, [
    fresh({ session: "s-text", start: BASE, turnId: "turn-1" })
      .search(["find_task", "update_task"])
      .invoke("update_task"),
    fresh({ session: "s-plain", start: BASE + 60_000 }).invoke("send_report"),
  ]);
  await client.query(`update trace_events set trace_id = 'tr-' || session_id`);
  const start = (session: string, turnId: string, at: number, message: string) =>
    client.query(
      `insert into trace_events (id, project_id, type, session_id, occurred_at, received_at, client_event_id, payload)
       values (gen_random_uuid(), $1, 'turn_start', $2, $3, $3, $4, jsonb_build_object('user_message', $5::text, 'turn_id', $6::text))`,
      [PROJECT_ID, session, new Date(at).toISOString(), `start-${turnId}`, message, turnId],
    );
  await start("s-text", "turn-1", BASE - 1_000, "mark the launch task done");
  await start("s-text", "turn-2", BASE + 30_000, "no, the other launch task");
  await client.query(
    `insert into events (project_id, occurred_at, cost_usd, input_tokens, output_tokens, trace_id) values
      ($1, $2, 0.25, 100, 10, 'tr-s-text'), ($1, $2, null, 5, 5, 'tr-s-plain')`,
    [PROJECT_ID, new Date(BASE).toISOString()],
  );
  turns = new Map(
    (
      await client.query<{ id: string; session_id: string }>(
        `select id, session_id from trace_turns`,
      )
    ).rows.map((row) => [row.session_id, row.id]),
  );
  ch = await createRqlTestClickHouse();
  await backfillToClickHouse(ch, db, [PROJECT_ID], BASE + 86_400_000);
  restore = await setClickHouseForWrites(ch.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  await client.close();
});

test("what each turn's traces cost", { skip }, async () => {
  const usage = await same("loadTurnUsage", async () =>
    Object.fromEntries(await loadTurnUsage(PROJECT_ID, [...turns.values()], db)),
  );
  assert.deepEqual(usage, {
    [turnOf("s-text")]: { costUsd: 0.25, tokens: 110 },
    [turnOf("s-plain")]: { costUsd: null, tokens: 10 },
  });
});

test("the person's messages in the window", { skip }, async () => {
  const counted = await same("countTextTurns", () => countTextTurns(PROJECT_ID, WINDOW, db));
  assert.equal(counted.messages, 2);
});

test("an example turn's next message", { skip }, async () => {
  const example = await same("loadTurnExample", () =>
    loadTurnExample(db as unknown as BoundReadDb, PROJECT_ID, turnOf("s-text")),
  );
  assert.equal(example?.next, "no, the other launch task");
});

function turnOf(session: string): string {
  const id = turns.get(session);
  if (!id) throw new Error(`no turn in ${session}`);
  return id;
}

async function same<T>(label: string, read: () => Promise<T>): Promise<T> {
  const pg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", () => {
    assert.equal(telemetryReadStore(), "clickhouse");
    return read();
  });
  assert.deepEqual(fromCh, pg, label);
  return pg;
}
