import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import type { DecodedSpan } from "@/lib/ingest/otlp/types";
import { createPiiIngest } from "@/lib/ingest/pii/ingest";
import { DEFAULT_PII_SETTINGS } from "@/lib/ingest/pii/settings";
import { traceTurnSteps, traceTurns } from "@/lib/ledger/schema";
import {
  agent,
  build,
  chat,
  type Db,
  deliver,
  PROJECT_ID,
  SESSION,
  send,
  span,
  T0,
  TRACE,
  tool,
  workflow,
} from "@/lib/ledger/turns/run-sessions-test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { listSessionList } from "@/lib/synthesis/traces/v2/sessions-list";
import { loadSessionRuns } from "@/lib/views/session-chat/runs-load";
import { loadSessionReplay } from "@/lib/views/session-replay/load";

/**
 * Which session a run is in, from an OTLP export to the Sessions list, on a real schema: every run
 * of the GenAI conventions (`invoke_*` roots, spans marked `gen_ai.agent.invocation.root`) makes
 * one turn, in the session that any span of its trace names, in whichever order its exports arrive.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";

async function setup(): Promise<Db> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'One', 'one'),
      ('${OTHER_PROJECT_ID}', '${ORGANIZATION_ID}', 'Two', 'two');
  `);
  return drizzle(client, { schema }) as unknown as Db;
}

const turnsOf = async (db: Db) =>
  (await db.select().from(traceTurns)).map((turn) => ({
    project: turn.projectId,
    session: turn.sessionId,
    key: turn.turnKey,
    tools: turn.invokeCount,
  }));
const runNames = async (db: Db) =>
  (await db.select().from(traceTurnSteps))
    .filter((step) => step.kind === "agent")
    .map((step) => step.targetId);
const sessions = async (db: Db, projectId = PROJECT_ID) =>
  (
    await listSessionList(
      projectId,
      { filter: "all", now: new Date(Date.now() + 6 * 60_000) },
      db as unknown as Parameters<typeof listSessionList>[2],
    )
  ).items.map((item) => ({ id: item.id, turns: item.turns }));
const storedRuns = async (db: Db, sessionId: string, projectId = PROJECT_ID) =>
  (await loadSessionRuns(projectId, sessionId, db)).runs.map((run) => ({
    trace: run.traceId,
    caller: run.caller,
    tools: run.calls.length,
  }));

/** One turn of the trace, in `session`, that the Sessions list shows and the replay opens. */
async function assertOneSession(db: Db, session = SESSION, tools = 0) {
  assert.deepEqual(await turnsOf(db), [
    { project: PROJECT_ID, session, key: `otlp:${TRACE}`, tools },
  ]);
  assert.deepEqual(await sessions(db), [{ id: session, turns: 1 }]);
  assert.ok(await loadSessionReplay(PROJECT_ID, session, db), "get_session finds the session");
}

test("an invoke_workflow root with nested invoke_agent and chat spans and no tool is one session", async () => {
  const db = await setup();
  await deliver(db, [[workflow(SESSION), agent(), chat()]]);
  await assertOneSession(db);
  assert.deepEqual(await runNames(db), ["order-sync"], "the nested agent is part of the run");
});

test("a framework entry point root (invoke_runner) is a run", async () => {
  const db = await setup();
  const runner = workflow(SESSION, { "gen_ai.operation.name": "invoke_runner" });
  await deliver(db, [[{ ...runner, name: "invoke_runner order-sync" }, chat()]]);
  await assertOneSession(db);
});

test("a span marked as the outermost invocation is the run of an HTTP server trace", async () => {
  const db = await setup();
  const server = span(1, { name: "POST /orders", kind: 2, attributes: {} });
  const run = agent(SESSION);
  run.attributes["gen_ai.agent.invocation.root"] = true;
  await deliver(db, [[server, run, chat()]]);
  await assertOneSession(db);
  assert.deepEqual(await runNames(db), ["pricing"]);
});

test("an invoke_* root and a marked span below it, from two processes, are one run of one turn", async () => {
  const marked = agent("conv-2");
  marked.attributes["gen_ai.agent.invocation.root"] = true;
  for (const exports of [
    [[workflow(SESSION), marked]],
    [[marked], [workflow(SESSION)]],
    [[workflow(SESSION)], [marked]],
  ]) {
    const db = await setup();
    await deliver(db, exports);
    await assertOneSession(db);
    assert.deepEqual(await runNames(db), ["order-sync"], "the run that started first names it");
  }
});

const ORDERS = (children: DecodedSpan[]): [string, DecodedSpan[][]][] => [
  ["one export", [[workflow(), ...children]]],
  ["children first", [children, [workflow()]]],
  ["root first", [[workflow()], children]],
];

for (const [order, exports] of ORDERS([agent(), chat(SESSION)]))
  test(`a root without a session id takes the one of a child: ${order}`, async () => {
    const db = await setup();
    await deliver(db, exports);
    await assertOneSession(db);
  });

for (const [order, exports] of ORDERS([chat(SESSION), tool(SESSION), tool(null, 5)]))
  test(`the same with tool calls is one turn that holds every call: ${order}`, async () => {
    const db = await setup();
    await deliver(db, exports);
    await assertOneSession(db, SESSION, 2);
  });

const EMAIL = "ana.rios@example.com";
/** PII Redaction of one process, on: each export is redacted on its own, as at ingest. */
const redaction = () =>
  createPiiIngest({
    settings: async () => ({ ...DEFAULT_PII_SETTINGS, enabled: true, salt: "project-salt" }),
    available: async () => true,
    now: Date.now,
    secret: () => "test-secret",
  });

for (const [order, exports] of ORDERS([chat(EMAIL), tool(EMAIL), tool(null, 5)]))
  test(`PII Redaction: a session id that is an email is one token on the run and its spans: ${order}`, async () => {
    const db = await setup();
    for (const spans of exports) {
      await send(db, spans, { redaction: redaction() });
      await build(db);
    }
    const stored = await db.select({ session: otelSpans.sessionId }).from(otelSpans);
    const [token, ...others] = new Set(stored.flatMap((row) => row.session ?? []));
    assert.match(token ?? "", /^\[EMAIL_[0-9a-f]{16}\]$/);
    assert.deepEqual(others, []);
    await assertOneSession(db, token, 2);
  });

test("PII Redaction: the same email under two session keys is one session", async () => {
  const db = await setup();
  const root = workflow(null, { "session.id": EMAIL });
  await send(db, [chat(EMAIL), tool(EMAIL)], { redaction: redaction() });
  await build(db);
  await send(db, [root], { redaction: redaction() });
  await build(db);
  const [turn, ...others] = await turnsOf(db);
  assert.match(turn?.session ?? "", /^\[EMAIL_[0-9a-f]{16}\]$/);
  assert.deepEqual(others, []);
});

test("tool calls stored before a root that names the session join the turn of the root", async () => {
  const db = await setup();
  await deliver(db, [[tool(null)], [workflow(SESSION)], [tool("conv-2", 5)]]);
  await assertOneSession(db, SESSION, 2);
});

test("the build of both exports at once gives the turn that one build for each export gives", async () => {
  const db = await setup();
  await send(db, [workflow()]);
  await send(db, [chat(SESSION), tool(null)]);
  await build(db);
  await assertOneSession(db, SESSION, 1);
});

test("the first session id in start order wins, a conversation id before an MCP transport session", async () => {
  const db = await setup();
  const mcpTool = tool(null, 2);
  mcpTool.attributes["mcp.session.id"] = "transport-1";
  await deliver(db, [[workflow(), mcpTool]]);
  await assertOneSession(db, "transport-1", 1);
  await deliver(db, [[chat("conv-late", 5)]]);
  await assertOneSession(db, "conv-late", 1);
  await deliver(db, [[chat("conv-early", 3)]]);
  await assertOneSession(db, "conv-early", 1);
});

test("the session id of the root wins over an earlier export's child", async () => {
  const db = await setup();
  await deliver(db, [[chat("conv-2"), tool("conv-2")], [workflow(SESSION)]]);
  await assertOneSession(db, SESSION, 1);
});

test("a trace with no session id anywhere stays a turn with its trace id, in no session", async () => {
  const db = await setup();
  await deliver(db, [[workflow(), chat(), tool()]]);
  assert.deepEqual(await turnsOf(db), [
    { project: PROJECT_ID, session: TRACE, key: `otlp:${TRACE}`, tools: 1 },
  ]);
  assert.deepEqual(await sessions(db), []);
});

test("a resent export adds no turn, moves none and asks for no build", async () => {
  const db = await setup();
  const exports = [[workflow()], [chat(SESSION), tool(SESSION)]];
  await deliver(db, exports);
  const before = await db.select().from(traceTurns);
  for (const spans of [...exports, ...exports]) {
    assert.equal(await send(db, spans), 0);
    await build(db);
  }
  const after = await db.select().from(traceTurns);
  assert.deepEqual(
    after.map((turn) => [turn.id, turn.sessionId]),
    before.map((turn) => [turn.id, turn.sessionId]),
  );
  await assertOneSession(db, SESSION, 1);
});

test("a run between two other turns of its session leaves both as they were", async () => {
  const db = await setup();
  const at = (trace: string, spans: DecodedSpan[], offset: number) =>
    spans.map((s) => ({
      ...s,
      traceId: trace.repeat(32),
      startUnixMs: s.startUnixMs + offset,
      endUnixMs: s.endUnixMs + offset,
    }));
  await deliver(db, [
    at("b", [workflow(SESSION), tool()], 0),
    at("c", [workflow()], 10_000),
    at("d", [workflow(SESSION), tool()], 20_000),
    at("c", [chat(SESSION), tool()], 10_000),
  ]);
  assert.deepEqual((await turnsOf(db)).map((turn) => [turn.session, turn.key, turn.tools]).sort(), [
    [SESSION, `otlp:${"b".repeat(32)}`, 1],
    [SESSION, `otlp:${"c".repeat(32)}`, 1],
    [SESSION, `otlp:${"d".repeat(32)}`, 1],
  ]);
  assert.deepEqual(await sessions(db), [{ id: SESSION, turns: 3 }]);
});

test("a bare chat root and a plain root make no turn", async () => {
  const db = await setup();
  const bare = { ...chat(SESSION), parentSpanId: null };
  const plain = span(1, {
    name: "GET /orders",
    traceId: "b".repeat(32),
    attributes: { "session.id": SESSION },
  });
  await deliver(db, [[bare], [plain]]);
  assert.deepEqual(await turnsOf(db), []);
  assert.deepEqual(await sessions(db), []);
});

test("switch off: a workflow makes no turn, and tool calls keep their own sessions", async () => {
  const db = await setup();
  const off = { flag: false };
  await deliver(db, [[workflow(SESSION), agent(), chat()]], off);
  assert.deepEqual(await turnsOf(db), []);
  await deliver(db, [[tool("conv-a", 4)], [tool("conv-b", 5)]], off);
  assert.deepEqual((await turnsOf(db)).map((turn) => turn.session).sort(), ["conv-a", "conv-b"]);
});

test("two projects with the same trace and session ids never share a session", async () => {
  const db = await setup();
  const other = { projectId: OTHER_PROJECT_ID };
  await deliver(db, [[workflow()]]);
  await deliver(db, [[workflow(), chat(SESSION)]], other);
  assert.deepEqual(await sessions(db), [], "the other project's span names no session here");
  assert.deepEqual(await sessions(db, OTHER_PROJECT_ID), [{ id: SESSION, turns: 1 }]);
  assert.deepEqual(
    (await turnsOf(db)).map((turn) => [turn.project, turn.session]).sort(),
    [
      [PROJECT_ID, TRACE],
      [OTHER_PROJECT_ID, SESSION],
    ].sort(),
  );
});

test("a session that no turn holds opens as its stored runs, also when only a child names it", async () => {
  const db = await setup();
  await deliver(db, [[workflow(), agent(), chat(SESSION), tool()]], { flag: false });
  assert.equal(await loadSessionReplay(PROJECT_ID, SESSION, db), null);
  assert.deepEqual(await storedRuns(db, SESSION), [
    { trace: TRACE, caller: "order-sync", tools: 1 },
  ]);
  assert.deepEqual(await storedRuns(db, "conv-unknown"), []);
});

test("the stored runs of a session are one project's", async () => {
  const db = await setup();
  const off = { flag: false };
  await deliver(db, [[workflow(), chat(SESSION)]], { ...off, projectId: OTHER_PROJECT_ID });
  assert.deepEqual(await storedRuns(db, SESSION), []);
  assert.deepEqual(await storedRuns(db, TRACE), []);
  // The same trace id here, outside the session: the other project's span does not bring it in.
  await deliver(db, [[workflow()]], off);
  assert.deepEqual(await storedRuns(db, SESSION), []);
  assert.equal((await storedRuns(db, SESSION, OTHER_PROJECT_ID)).length, 1);
});

test("the Sessions list shows a workflow root's own ask, not the prompt of a model call in it", async () => {
  const db = await setup();
  const ask = (text: string) => ({
    "gen_ai.input.messages": JSON.stringify([
      { role: "user", parts: [{ type: "text", content: text }] },
    ]),
  });
  const call = chat();
  Object.assign(call.attributes, ask("Price this line"));
  await deliver(db, [[workflow(SESSION, ask("Sync the orders of today")), call]]);
  const { items } = await listSessionList(
    PROJECT_ID,
    { filter: "all" },
    db as unknown as Parameters<typeof listSessionList>[2],
  );
  assert.equal(items[0]?.firstMessage, "Sync the orders of today");
});
