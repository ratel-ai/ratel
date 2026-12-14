import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { telemetryReadStore, withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { IntentGraphDb } from "@/lib/readings/intent-graph/queries";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import {
  firstBoostFromGraphAt,
  listBoostingGraphKeysSince,
  loadOutcomesAroundLive,
  loadShadowSelections,
} from "./queries";

/**
 * The Boost reads of trace events give the same answer from ClickHouse as from Postgres
 * (RTL-2267): the shadow turns' queries, the outcomes around a graph going live (searches, tool
 * calls and their hits), and the graph keys a runtime boosted from, with the switch between
 * graphs. Events are seeded in Postgres and reach ClickHouse through the backfill. Without
 * `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const LIVE_AT = new Date("2026-09-20T12:00:00Z");
const NOW = new Date("2026-10-02T00:00:00Z");
let client: PGlite;
let db: IntentGraphDb;
let ch: RqlTestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  client = await createMigratedPGlite();
  db = drizzle(client, { schema }) as unknown as IntentGraphDb;
  await seed();
  ch = await createRqlTestClickHouse();
  await backfillToClickHouse(ch, db, [PROJECT], NOW.getTime());
  restore = await setClickHouseForWrites(ch.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  await client.close();
});

test("the shadow turns with their searches' queries", { skip }, async () => {
  const turns = await same("loadShadowSelections", () =>
    loadShadowSelections(PROJECT, "cloud/billing-agent", new Date("2026-09-01T00:00:00Z"), db),
  );
  assert.deepEqual(
    turns.map((turn) => turn.query),
    ["deploy the build", null],
  );
});

test("the outcomes before and after a graph went live", { skip }, async () => {
  const own = await same("loadOutcomesAroundLive own", () =>
    loadOutcomesAroundLive(PROJECT, "cloud/billing-agent", LIVE_AT, 14, db, at(48)),
  );
  assert.deepEqual(own, {
    before: { turns: 1, recallAt5: 1 },
    after: { turns: 2, recallAt5: 1 },
  });
  const merged = await same("loadOutcomesAroundLive merged", () =>
    loadOutcomesAroundLive(PROJECT, "cloud", LIVE_AT, 14, db, at(48)),
  );
  assert.deepEqual(merged.after, { turns: 5, recallAt5: 2 / 3 });
  await same("loadOutcomesAroundLive none", () =>
    loadOutcomesAroundLive(PROJECT, "cloud/nobody", LIVE_AT, 14, db, at(48)),
  );
});

test("the graph keys a runtime boosted from, after its switch", { skip }, async () => {
  const keys = await same("listBoostingGraphKeysSince", async () => [
    ...(await listBoostingGraphKeysSince(PROJECT, new Date(t(0)), db)),
  ]);
  assert.deepEqual(keys.sort(), ["cloud/b", "cloud/c"]);
  assert.deepEqual(
    await same("listBoostingGraphKeysSince late", async () => [
      ...(await listBoostingGraphKeysSince(PROJECT, new Date(t(16)), db)),
    ]),
    [],
  );
});

test("the first boost from a graph", { skip }, async () => {
  const now = new Date(t(20));
  const first = await same("firstBoostFromGraphAt b", () =>
    firstBoostFromGraphAt(PROJECT, "cloud/b", db, now),
  );
  assert.equal(first?.toISOString(), t(15));
  assert.equal(
    (
      await same("firstBoostFromGraphAt c", () =>
        firstBoostFromGraphAt(PROJECT, "cloud/c", db, now),
      )
    )?.toISOString(),
    t(6),
  );
  assert.equal(
    await same("firstBoostFromGraphAt a", () => firstBoostFromGraphAt(PROJECT, "cloud/a", db, now)),
    null,
  );
});

async function same<T>(label: string, read: () => Promise<T>): Promise<T> {
  const pg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", () => {
    assert.equal(telemetryReadStore(), "clickhouse");
    return read();
  });
  assert.deepEqual(fromCh, pg, label);
  return pg;
}

function at(hoursFromLive: number, seconds = 0): Date {
  return new Date(LIVE_AT.getTime() + hoursFromLive * 3_600_000 + seconds * 1_000);
}

function t(minute: number): string {
  return new Date(Date.UTC(2026, 8, 30, 10, minute)).toISOString();
}

let n = 0;
async function event(row: {
  type: string;
  source: string;
  at: Date | string;
  session?: string | null;
  turn?: string | null;
  tool?: string | null;
  query?: string | null;
  payload?: Record<string, unknown>;
}): Promise<string> {
  n += 1;
  const id = `eeeeeeee-eeee-4eee-8eee-${String(n).padStart(12, "0")}`;
  const iso = row.at instanceof Date ? row.at.toISOString() : row.at;
  await client.query(
    `insert into trace_events (id, project_id, type, ingest_source, source_id, session_id, turn_id,
       tool_id, query, client_event_id, occurred_at, received_at, payload)
     values ($1, $2, $3, 'runtime', $4, $5, $6, $7, $8, $9, $10, $10, $11::jsonb)`,
    [
      id,
      PROJECT,
      row.type,
      row.source,
      row.session === undefined ? "s" : row.session,
      row.turn ?? null,
      row.tool ?? null,
      row.query ?? null,
      `c-${n}`,
      iso,
      JSON.stringify(row.payload ?? {}),
    ],
  );
  return id;
}

async function hit(eventId: string, target: string, rank = 0): Promise<void> {
  await client.query(
    `insert into trace_event_hits (trace_event_id, project_id, rank, target_type, target_id)
     values ($1, $2, $3, 'tool', $4)`,
    [eventId, PROJECT, rank, target],
  );
}

/**
 * Outcomes (as in `queries.integration.test.ts`): before, turn b1 searched twice and used the
 * tool its last search ranked fifth; after, a1 used its first result, a3 pairs a search and a call
 * in one instant, a2 calls before any search, support-agent's x1 counts only for the merged graph,
 * a turn given in the payload counts too, and a null session is a turn that confirms nothing.
 * Boosts: billing-agent on graph A from :00 boosting at :05, on B from :10 boosting at :15;
 * support-agent on C only, boosting at :06; a boost with no intent changes nothing.
 */
async function seed(): Promise<void> {
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
  `);
  const b = "billing-agent";
  await hit(await event({ type: "search", source: b, turn: "b1", at: at(-5) }), "docker_build");
  const second = await event({ type: "search", source: b, turn: "b1", at: at(-5, 1) });
  await hit(second, "docker_build");
  await hit(second, "send_email", 1);
  await hit(second, "gh_run_list", 4);
  await event({ type: "invoke_start", source: b, turn: "b1", at: at(-5, 2), tool: "gh_run_list" });
  await event({ type: "invoke_error", source: b, turn: "b1", at: at(-5, 3), tool: "gh_run_list" });
  await hit(await event({ type: "search", source: b, turn: "a1", at: at(2) }), "gh_run_list");
  await event({ type: "invoke_start", source: b, turn: "a1", at: at(2, 1), tool: "gh_run_list" });
  await hit(
    await event({ type: "search", source: "support-agent", turn: "x1", at: at(2) }),
    "send_email",
  );
  await event({
    type: "invoke_start",
    source: "support-agent",
    turn: "x1",
    at: at(2, 1),
    tool: "docker_build",
  });
  await event({ type: "invoke_start", source: b, turn: "a2", at: at(3), tool: "docker_build" });
  await hit(await event({ type: "search", source: b, turn: "a3", at: at(4) }), "send_email", 2);
  await event({ type: "invoke_start", source: b, turn: "a3", at: at(4), tool: "send_email" });
  await hit(
    await event({ type: "search", source: "support-agent", at: at(5), payload: { turn_id: 7 } }),
    "send_email",
  );
  await event({ type: "search", source: "support-agent", session: null, turn: "n1", at: at(6) });
  await event({
    type: "invoke_start",
    source: "support-agent",
    session: null,
    turn: "n1",
    at: at(6, 1),
    tool: "x",
  });

  const status = (key: string) => ({ status: "active", reason: "enabled", graph_key: key });
  await event({ type: "usage_ranking_status", source: b, at: t(0), payload: status("cloud/a") });
  await event({ type: "usage_boost", source: b, at: t(5), payload: { intent: "i1" } });
  await event({ type: "usage_ranking_status", source: b, at: t(10), payload: status("cloud/b") });
  await event({ type: "usage_boost", source: b, at: t(12), payload: { intent: null } });
  await event({ type: "usage_boost", source: b, at: t(15), payload: { intent: "i2" } });
  await event({
    type: "usage_ranking_status",
    source: "support-agent",
    at: t(1),
    payload: status("cloud/c"),
  });
  await event({
    type: "usage_boost",
    source: "support-agent",
    at: t(6),
    payload: { intent: "i3" },
  });
  await client.query(
    `insert into intent_graph_runtime_status (project_id, source_id, status, reason, rev, graph_key, learn, observed_at)
     values ($1, 'billing-agent', 'active', 'enabled', 5, 'cloud/b', false, $2),
            ($1, 'support-agent', 'active', 'enabled', 2, 'cloud/c', false, $2)`,
    [PROJECT, t(10)],
  );

  // Shadow turns: one whose search is stored, one whose search aged out.
  const search = await event({
    type: "search",
    source: b,
    at: "2026-09-25T09:00:00Z",
    query: "deploy the build",
  });
  await client.query(
    `insert into intent_graph_shadow_turns (project_id, graph_key, search_event_id, occurred_at,
       plain_ids, boosted_ids, live, reported, invoked_tool_id)
     values ($1, 'cloud/billing-agent', $2, '2026-09-25T09:00:00Z', '["a","b"]', '["b","a"]', true, false, 'b'),
            ($1, 'cloud/billing-agent', 'dddddddd-dddd-4ddd-8ddd-000000000001', '2026-09-26T09:00:00Z',
             '["a"]', '["a"]', false, true, 'a')`,
    [PROJECT, search],
  );
}
