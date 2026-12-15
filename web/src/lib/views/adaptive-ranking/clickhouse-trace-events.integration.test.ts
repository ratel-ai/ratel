import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { BuildableHit, BuildableTraceEvent } from "@/lib/ingest/trace-events/clickhouse-write";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { IntentGraphDb } from "@/lib/readings/intent-graph/queries";
import {
  firstBoostFromGraphAt,
  listBoostingGraphKeysSince,
  loadOutcomesAroundLive,
  loadShadowSelections,
} from "./queries";

/**
 * The Boost reads of trace events on ClickHouse (RTL-2267): the shadow turns' queries, the
 * outcomes around a graph going live (searches, tool calls and their hits), and the graph keys a
 * runtime boosted from, with the switch between graphs. Events are seeded in ClickHouse; the
 * shadow turns and the runtime status stay in Postgres.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const LIVE_AT = new Date("2026-09-20T12:00:00Z");
let client: PGlite;
let db: IntentGraphDb;

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema }) as unknown as IntentGraphDb;
  await seed();
});

after(async () => {
  await client.close();
});

test("the shadow turns with their searches' queries", async () => {
  const turns = await loadShadowSelections(
    PROJECT,
    "cloud/billing-agent",
    new Date("2026-09-01T00:00:00Z"),
    db,
  );
  assert.deepEqual(
    turns.map((turn) => turn.query),
    ["deploy the build", null],
  );
});

test("the outcomes before and after a graph went live", async () => {
  const own = await loadOutcomesAroundLive(PROJECT, "cloud/billing-agent", LIVE_AT, 14, at(48));
  assert.deepEqual(own, {
    before: { turns: 1, recallAt5: 1 },
    after: { turns: 2, recallAt5: 1 },
  });
  const merged = await loadOutcomesAroundLive(PROJECT, "cloud", LIVE_AT, 14, at(48));
  assert.deepEqual(merged.after, { turns: 5, recallAt5: 2 / 3 });
  assert.deepEqual(await loadOutcomesAroundLive(PROJECT, "cloud/nobody", LIVE_AT, 14, at(48)), {
    before: { turns: 0, recallAt5: null },
    after: { turns: 0, recallAt5: null },
  });
});

test("the graph keys a runtime boosted from, after its switch", async () => {
  const keys = [...(await listBoostingGraphKeysSince(PROJECT, new Date(t(0)), db))];
  assert.deepEqual(keys.sort(), ["cloud/b", "cloud/c"]);
  assert.deepEqual([...(await listBoostingGraphKeysSince(PROJECT, new Date(t(16)), db))], []);
});

test("the first boost from a graph", async () => {
  const now = new Date(t(20));
  const first = await firstBoostFromGraphAt(PROJECT, "cloud/b", db, now);
  assert.equal(first?.toISOString(), t(15));
  assert.equal((await firstBoostFromGraphAt(PROJECT, "cloud/c", db, now))?.toISOString(), t(6));
  assert.equal(await firstBoostFromGraphAt(PROJECT, "cloud/a", db, now), null);
});

function at(hoursFromLive: number, seconds = 0): Date {
  return new Date(LIVE_AT.getTime() + hoursFromLive * 3_600_000 + seconds * 1_000);
}

function t(minute: number): string {
  return new Date(Date.UTC(2026, 8, 30, 10, minute)).toISOString();
}

let n = 0;
const events: (BuildableTraceEvent & { hits: BuildableHit[] })[] = [];

function event(row: {
  type: string;
  source: string;
  at: Date | string;
  session?: string | null;
  turn?: string | null;
  tool?: string | null;
  query?: string | null;
  payload?: Record<string, unknown>;
}): string {
  n += 1;
  const id = `eeeeeeee-eeee-4eee-8eee-${String(n).padStart(12, "0")}`;
  const at = new Date(row.at);
  events.push({
    id,
    projectId: PROJECT,
    type: row.type,
    ingestSource: "runtime",
    sourceId: row.source,
    sessionId: row.session === undefined ? "s" : row.session,
    turnId: row.turn ?? null,
    toolId: row.tool ?? null,
    query: row.query ?? null,
    clientEventId: `c-${n}`,
    occurredAt: at,
    receivedAt: at,
    payload: row.payload ?? {},
    hits: [],
  });
  return id;
}

function hit(eventId: string, target: string, rank = 0): void {
  events
    .find((row) => row.id === eventId)
    ?.hits.push({ rank, targetType: "tool", targetId: target });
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
  hit(event({ type: "search", source: b, turn: "b1", at: at(-5) }), "docker_build");
  const second = event({ type: "search", source: b, turn: "b1", at: at(-5, 1) });
  hit(second, "docker_build");
  hit(second, "send_email", 1);
  hit(second, "gh_run_list", 4);
  event({ type: "invoke_start", source: b, turn: "b1", at: at(-5, 2), tool: "gh_run_list" });
  event({ type: "invoke_error", source: b, turn: "b1", at: at(-5, 3), tool: "gh_run_list" });
  hit(event({ type: "search", source: b, turn: "a1", at: at(2) }), "gh_run_list");
  event({ type: "invoke_start", source: b, turn: "a1", at: at(2, 1), tool: "gh_run_list" });
  hit(event({ type: "search", source: "support-agent", turn: "x1", at: at(2) }), "send_email");
  event({
    type: "invoke_start",
    source: "support-agent",
    turn: "x1",
    at: at(2, 1),
    tool: "docker_build",
  });
  event({ type: "invoke_start", source: b, turn: "a2", at: at(3), tool: "docker_build" });
  hit(event({ type: "search", source: b, turn: "a3", at: at(4) }), "send_email", 2);
  event({ type: "invoke_start", source: b, turn: "a3", at: at(4), tool: "send_email" });
  hit(
    event({ type: "search", source: "support-agent", at: at(5), payload: { turn_id: 7 } }),
    "send_email",
  );
  event({ type: "search", source: "support-agent", session: null, turn: "n1", at: at(6) });
  event({
    type: "invoke_start",
    source: "support-agent",
    session: null,
    turn: "n1",
    at: at(6, 1),
    tool: "x",
  });

  const status = (key: string) => ({ status: "active", reason: "enabled", graph_key: key });
  event({ type: "usage_ranking_status", source: b, at: t(0), payload: status("cloud/a") });
  event({ type: "usage_boost", source: b, at: t(5), payload: { intent: "i1" } });
  event({ type: "usage_ranking_status", source: b, at: t(10), payload: status("cloud/b") });
  event({ type: "usage_boost", source: b, at: t(12), payload: { intent: null } });
  event({ type: "usage_boost", source: b, at: t(15), payload: { intent: "i2" } });
  event({
    type: "usage_ranking_status",
    source: "support-agent",
    at: t(1),
    payload: status("cloud/c"),
  });
  event({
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
  const search = event({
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
  await seedTraceEvents(events);
}
