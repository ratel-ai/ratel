import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { parseTraceEvents } from "@/lib/ingest/trace-events/parse";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import type { getDb } from "@/lib/platform/db/client";
import { runMigrations } from "@/lib/platform/db/migrate";
import { clearTraceData } from "@/lib/synthesis/traces/clickhouse/test-support";
import { type BuildJobDeps, buildProjectTraceTurns } from "./build-job";
import {
  closeIdleTraceTurns,
  getTraceTurnsCursor,
  listTurnEventHits,
  listTurnEventsPage,
  loadReloadableTurns,
  loadRunTraceTurns,
  type TurnEventsSettle,
  writeTurnPage,
} from "./queries";

/**
 * The turn build while an ingest transaction is still open. `received_at` is the start of the
 * ingest transaction, so a batch can commit after a build has read rows received later. Two
 * connections, which PGlite does not have: with TEST_POSTGRES_URL (a server where a database may
 * be created) this runs on a database of its own.
 */
const server = process.env.TEST_POSTGRES_URL;
const DATABASE = `ratel_turn_build_race_${process.pid}`;
const PROJECT = "11111111-1111-4111-8111-111111111111";
const needsServer = { skip: server ? false : "TEST_POSTGRES_URL is not set" };

type Db = ReturnType<typeof getDb>;

let pool: Pool;
let db: Db;
let url: string;

before(async () => {
  if (!server) return;
  await asAdmin(`create database ${DATABASE}`);
  const target = new URL(server);
  target.pathname = `/${DATABASE}`;
  url = target.href;
  await runMigrations({ url, sslMode: "disable" });
  pool = new Pool({ connectionString: url, max: 4 });
  db = drizzle(pool) as unknown as Db;
  await pool.query(
    `insert into projects (id, organization_id, name, slug) values ($1, $1, 'Agent', 'agent')`,
    [PROJECT],
  );
});

after(async () => {
  if (!server) return;
  await pool.end();
  await asAdmin(`drop database ${DATABASE}`);
});

async function asAdmin(statement: string): Promise<void> {
  const client = new Client({ connectionString: server });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

async function reset(): Promise<void> {
  await pool.query("delete from trace_turn_steps; delete from trace_turns");
  // The trace events are in ClickHouse, their only store.
  await clearTraceData();
  await pool.query("update projects set trace_turns_built_through = null");
}

let seq = 0;

/**
 * One run of an agent: a search and the call of the tool it found, in a session of its own. Each
 * run has its own source and tool, so that two open batches do not wait for the same counter row.
 */
function run(session: string): Record<string, unknown>[] {
  const envelope = (body: Record<string, unknown>) => {
    seq += 1;
    return {
      v: 2,
      ts: Date.now() - 60_000 + seq,
      session_id: session,
      source_id: `app-${session}`,
      event_id: `evt-${session}-${seq}`,
      ...body,
    };
  };
  const invocation = `inv-${session}`;
  const tool = `list_tasks_${session}`;
  return [
    envelope({
      type: "search",
      query: "find the open tasks",
      origin: "agent",
      top_k: 1,
      hits: [{ tool_id: tool, score: 0.9 }],
    }),
    envelope({ type: "invoke_start", tool_id: tool, invocation_id: invocation }),
    envelope({ type: "invoke_end", tool_id: tool, invocation_id: invocation, took_ms: 40 }),
  ];
}

async function ingest(into: Db, events: Record<string, unknown>[]): Promise<void> {
  const { valid, rejected } = parseTraceEvents(events);
  assert.deepEqual(rejected, []);
  await insertTraceEvents(
    PROJECT,
    valid.map((e) => ({ ...e, ingestSource: "runtime" as const })),
    into,
  );
}

/**
 * An ingest transaction on a connection of its own that stays open until `commit` is called.
 * `write: "first"` stores `session` before it waits, `"last"` only once `commit` is called: an
 * ingest that has started, and so has its `received_at`, but has not written yet.
 */
async function openIngest(session: string, write: "first" | "last") {
  const client = new Client({ connectionString: url });
  await client.connect();
  let commit: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    commit = resolve;
  });
  let opened: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    opened = resolve;
  });
  const done = (drizzle(client) as unknown as Db)
    .transaction(async (tx) => {
      const into = tx as unknown as Db;
      if (write === "first") await ingest(into, run(session));
      else await into.execute(sql`select 1`);
      opened();
      await gate;
      if (write === "last") await ingest(into, run(session));
    })
    .finally(() => client.end());
  await ready;
  return {
    commit: async () => {
      commit();
      await done;
    },
  };
}

function deps(settle: TurnEventsSettle, over: Partial<BuildJobDeps> = {}): Partial<BuildJobDeps> {
  return {
    getCursor: (p) => getTraceTurnsCursor(p, db),
    listEvents: (p, since, _db, limit) => listTurnEventsPage(p, since, db, limit, settle),
    listHits: (ids) => listTurnEventHits(ids, db),
    loadTurns: (p, sessions, keys, reach) => loadReloadableTurns(p, sessions, keys, reach, db),
    loadRunTurns: (p, traceIds, runIds) => loadRunTraceTurns(p, traceIds, runIds, db),
    writePage: (input) => writeTurnPage(input, db),
    closeIdle: (p, idleBefore, now) => closeIdleTraceTurns(p, idleBefore, now, db),
    enqueueBuild: async () => null,
    observability: { trackSystemEvent: async () => {} },
    salt: "test-salt",
    ...over,
  };
}

async function sessionsWithTurns(): Promise<string[]> {
  const { rows } = await pool.query<{ session_id: string }>(
    "select distinct session_id from trace_turns order by session_id",
  );
  return rows.map((row) => row.session_id);
}

for (const [name, write] of [
  ["a batch that commits after a build read later rows still gets its turn", "first"],
  ["a batch that has not written yet when a build reads later rows still gets its turn", "last"],
] as const) {
  test(name, needsServer, async () => {
    await reset();
    const late = await openIngest("sess-late", write);
    // A later batch commits while the first one is still open: its received_at is later.
    await ingest(db, run("sess-next"));

    try {
      // This build must not move the cursor past the open batch; it does not wait for it.
      await buildProjectTraceTurns(PROJECT, deps({ waitMs: 0 }));
    } finally {
      await late.commit();
    }
    // The build that the late batch's own ingest asks for.
    await buildProjectTraceTurns(PROJECT, deps({ waitMs: 0 }));

    assert.deepEqual(await sessionsWithTurns(), ["sess-late", "sess-next"]);
  });
}

test(
  "a build waits for an earlier batch that commits while it waits, then builds both",
  needsServer,
  async () => {
    await reset();
    const late = await openIngest("sess-late", "first");
    await ingest(db, run("sess-next"));
    let waits = 0;

    try {
      await buildProjectTraceTurns(
        PROJECT,
        deps({
          waitMs: 5_000,
          pollMs: 1,
          sleep: async () => {
            waits += 1;
            if (waits === 1) await late.commit();
          },
        }),
      );
    } finally {
      await late.commit();
    }

    assert.ok(waits >= 1, "the build waited for the open batch");
    assert.deepEqual(await sessionsWithTurns(), ["sess-late", "sess-next"]);
  },
);
