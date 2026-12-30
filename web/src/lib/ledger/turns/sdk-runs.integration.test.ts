import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { parseTraceEvents } from "@/lib/ingest/trace-events/parse";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import { traceTurns } from "@/lib/ledger/schema";
import {
  build,
  chat,
  type Db,
  PROJECT_ID,
  SESSION,
  send,
  T0,
  TRACE,
  workflow,
} from "@/lib/ledger/turns/run-sessions-test-support";
import { clearTraceTables } from "@/lib/platform/clickhouse/test-rows";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";

/**
 * An agent that sends the Ratel SDK's events and OpenTelemetry under one name: every run is one
 * turn, with and without a tool call, in whichever order the two exports arrive.
 */

/** The SDK source and the `service.name` of the test spans. */
const NAME = "order-service";
const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";

async function setup(): Promise<Db> {
  await clearTraceTables();
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug)
      values ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'One', 'one');
  `);
  const db = drizzle(client, { schema }) as unknown as Db;
  // An earlier run opened the source's facts era: from here on its OTLP tool rows are dropped.
  await sdk(db, "opened", {
    session_id: "earlier",
    ts: T0 - 60_000,
    turn_id: undefined,
    trace_id: undefined,
  });
  await client.exec(
    `update runtime_event_sources set facts_started_at = to_timestamp(${(T0 - 60_000) / 1000})`,
  );
  await build(db);
  return db;
}

/** One tool call as the SDK reports it. */
async function sdk(db: Db, id: string, over: Record<string, unknown> = {}): Promise<void> {
  const base = {
    v: 2,
    source_id: NAME,
    session_id: SESSION,
    turn_id: "turn-1",
    trace_id: TRACE,
    invocation_id: id,
    tool_id: "get_order",
    ts: T0 + 300,
    ...over,
  };
  const { valid } = parseTraceEvents([
    { ...base, type: "invoke_start", event_id: `${id}-start`, args_size_bytes: 1 },
    {
      ...base,
      type: "invoke_end",
      event_id: `${id}-end`,
      took_ms: 20,
      result_size_bytes: 1,
      ts: base.ts + 20,
    },
  ]);
  assert.equal(valid.length, 2);
  await insertTraceEvents(
    PROJECT_ID,
    valid.map((event) => ({ ...event, ingestSource: "runtime" as const })),
    db,
  );
}

const turnsOf = async (db: Db) =>
  (await db.select().from(traceTurns))
    .filter((turn) => turn.sessionId !== "earlier")
    .map((turn) => [turn.turnKey, turn.invokeCount]);

const root = () => [workflow(SESSION), chat(SESSION)];

test("a run with no tool call makes one turn, also when the SDK sends events under the same name", async () => {
  const db = await setup();
  await send(db, root());
  await build(db);
  assert.deepEqual(await turnsOf(db), [[`otlp:${TRACE}`, 0]]);
});

test("a run whose calls the SDK reported makes one turn: the SDK's", async (t) => {
  await t.test("the calls arrive first", async () => {
    const db = await setup();
    await sdk(db, "call");
    await build(db);
    await send(db, root());
    await build(db);
    assert.deepEqual(await turnsOf(db), [["declared:turn-1", 1]]);
  });
  await t.test("the run arrives first", async () => {
    const db = await setup();
    await send(db, root());
    await build(db);
    assert.deepEqual(await turnsOf(db), [[`otlp:${TRACE}`, 0]]);
    await sdk(db, "call");
    await build(db);
    assert.deepEqual(await turnsOf(db), [["declared:turn-1", 1]]);
  });
  await t.test("both in one build, in two sessions", async () => {
    const db = await setup();
    await sdk(db, "call", { session_id: "sdk-session" });
    await send(db, root());
    await build(db);
    assert.deepEqual(await turnsOf(db), [["declared:turn-1", 1]]);
  });
  await t.test("the calls carry no trace id", async () => {
    const db = await setup();
    await sdk(db, "call", { trace_id: undefined });
    await build(db);
    await send(db, root());
    await build(db);
    assert.deepEqual(await turnsOf(db), [["declared:turn-1", 1]]);
  });
});

test("the SDK's turn is found after the session went on to its next turn", async () => {
  const db = await setup();
  await sdk(db, "call");
  await sdk(db, "next", { turn_id: "turn-2", trace_id: "b".repeat(32), ts: T0 + 60_000 });
  await build(db);
  await send(db, root());
  await build(db);
  assert.deepEqual((await turnsOf(db)).sort(), [
    ["declared:turn-1", 1],
    ["declared:turn-2", 1],
  ]);
});
