import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";
import { COVERAGE_EVENTS, loadCoverage } from "@/lib/views/health/hallucinations/page-queries";

/**
 * What the captured model calls of a window hold for the rules to read: a conversation at all, and
 * one with a tool's result. Read from the newest calls only, because each check opens a call's
 * whole message text.
 */

const NOW = new Date("2026-09-02T00:00:00Z");
const WINDOW = { from: new Date("2026-08-26T00:00:00Z"), to: NOW };
const at = (minutesAgo: number) => new Date(NOW.getTime() - minutesAgo * 60_000);
const USER = [{ role: "user", content: "Where is the crane?" }];
const WITH_TOOL = [...USER, { role: "tool", content: "Gate 4" }];

interface Call {
  occurred: Date | null;
  received?: Date;
  payload: unknown;
}

async function addCalls(client: PGlite, calls: Call[]) {
  await client.query(
    `insert into events (project_id, occurred_at, received_at, payload)
     select $1::uuid, (c->>'occurred')::timestamptz, (c->>'received')::timestamptz, c->'payload'
     from jsonb_array_elements($2::jsonb) c`,
    [
      PROJECT_ID,
      JSON.stringify(calls.map((c) => ({ ...c, received: c.received ?? c.occurred ?? NOW }))),
    ],
  );
}

async function read(calls: Call[]) {
  const { client, db } = await setupDb();
  await addCalls(client, calls);
  const { replies, toolContent } = await loadCoverage(PROJECT_ID, WINDOW, db as never);
  return { replies, toolContent };
}

test("a conversation with a tool's result is both; one without is a conversation only", async () => {
  assert.deepEqual(await read([{ occurred: at(5), payload: { messages: WITH_TOOL } }]), {
    replies: true,
    toolContent: true,
  });
  assert.deepEqual(await read([{ occurred: at(5), payload: { messages: USER } }]), {
    replies: true,
    toolContent: false,
  });
});

test("no call, a call without messages and a call outside the window hold nothing", async () => {
  const nothing = { replies: false, toolContent: false };
  assert.deepEqual(await read([]), nothing);
  assert.deepEqual(await read([{ occurred: at(5), payload: { model: "m" } }]), nothing);
  assert.deepEqual(
    await read([
      { occurred: at(8 * 24 * 60), payload: { messages: WITH_TOOL } },
      { occurred: NOW, payload: { messages: WITH_TOOL } },
    ]),
    nothing,
  );
});

test("a call sent without its own time counts by when it was received", async () => {
  assert.deepEqual(
    await read([{ occurred: null, received: at(5), payload: { messages: WITH_TOOL } }]),
    { replies: true, toolContent: true },
  );
});

test("only the window's newest calls are opened", async () => {
  const newer = Array.from({ length: COVERAGE_EVENTS - 1 }, (_, i) => ({
    occurred: at(i + 1),
    payload: { messages: USER },
  }));
  const tool = (minutesAgo: number) => ({
    occurred: at(minutesAgo),
    payload: { messages: WITH_TOOL },
  });
  assert.equal((await read([...newer, tool(COVERAGE_EVENTS + 1)])).toolContent, true);
  assert.equal(
    (await read([...newer, ...newer.slice(0, 1), tool(COVERAGE_EVENTS + 1)])).toolContent,
    false,
  );
});
