import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { loadFollowUpTurns } from "@/lib/readings/trace-signals/outcomes/text-queries";
import {
  type Db,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";

/** The follow-up rules' read against a real schema: each turn's message, and the turns a silence cut. */

const AT = Date.parse("2026-09-01T09:00:00Z");
const MINUTE = 60_000;

let database: Promise<{ client: PGlite; db: Db }> | null = null;
const seeded = () => {
  database ??= setupDb();
  return database;
};

async function storedTurn(
  client: PGlite,
  session: string,
  key: string,
  minute: number,
  over: { source?: string; endedBy?: string; searches?: number } = {},
): Promise<string> {
  const id = randomUUID();
  const at = new Date(AT + minute * MINUTE).toISOString();
  const { source = "otlp", endedBy = "next_turn", searches = 0 } = over;
  await client.query(
    `insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, ended_by, started_at, ended_at, last_received_at, search_count)
     values ($1, $2, $3, $4, $5, 'otlp', 'closed', $6, $7, $7, $7, $8)`,
    [id, PROJECT_ID, session, key, source, endedBy, at, searches],
  );
  await client.query(
    `insert into trace_turn_outcomes (turn_id, project_id, session_id, started_at, ended_at, rule_version)
     values ($1, $2, $3, $4, $4, 1)`,
    [id, PROJECT_ID, session, at],
  );
  return id;
}

async function event(
  session: string,
  type: string,
  minute: number,
  payload: Record<string, unknown>,
  traceId: string,
) {
  const at = new Date(AT + minute * MINUTE);
  await seedTraceEvents([
    {
      id: randomUUID(),
      projectId: PROJECT_ID,
      type,
      sessionId: session,
      occurredAt: at,
      receivedAt: at,
      clientEventId: randomUUID(),
      traceId,
      errorMessage: null,
      payload,
    },
  ]);
}

test("each turn comes with its own message; a session of one turn is not read", async () => {
  const { client, db } = await seeded();
  const ids = [
    await storedTurn(client, "chat", "otlp:tr-1", 0),
    await storedTurn(client, "chat", "otlp:tr-2", 1),
  ];
  await storedTurn(client, "alone", "otlp:tr-3", 0);
  await event("chat", "otlp_model_call", 0, { prompt: "Any update on order 64?" }, "tr-1");
  await event("chat", "otlp_model_call", 1, { prompt: "Try again?" }, "tr-2");
  const read = await loadFollowUpTurns(PROJECT_ID, ["chat", "alone"], db);
  assert.deepEqual(
    read.map((turn) => [turn.turnId, turn.message, turn.afterPause]),
    [
      [ids[0], "Any update on order 64?", false],
      [ids[1], "Try again?", false],
    ],
  );
});

test("an inferred turn after a silence is marked, unless a message came in between", async () => {
  const { client, db } = await seeded();
  const inferred = { source: "inferred", endedBy: "gap" };
  for (const session of ["quiet", "spoken"]) {
    await storedTurn(client, session, `inferred:${session}-1`, 0, inferred);
    await storedTurn(client, session, `inferred:${session}-2`, 3, { ...inferred, endedBy: "idle" });
    // Closed as idle: what comes after is another visit.
    await storedTurn(client, session, `inferred:${session}-3`, 90, inferred);
  }
  await event(
    "spoken",
    "turn_start",
    2,
    { turn_id: "u-1", user_message: "Now the other board" },
    "tr-spoken",
  );
  const pauses = async (session: string) =>
    (await loadFollowUpTurns(PROJECT_ID, [session], db)).map((turn) => turn.afterPause);
  assert.deepEqual(await pauses("quiet"), [false, true, false]);
  assert.deepEqual(await pauses("spoken"), [false, false, false]);
});

// Opened in `before`, so the tests share it: a database a test opens is given back when that test ends.
test.before(() => seeded());

test.after(async () => {
  if (database) await (await database).client.close();
});
