import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { type PersistSpansDeps, persistDecodedSpans } from "@/lib/ingest/otlp/ingest-spans";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import { type SettleRequest, settleRunSessions } from "@/lib/ingest/otlp/run-sessions";
import type { AttrMap, DecodedSpan } from "@/lib/ingest/otlp/types";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import { traceTurnSteps, traceTurns } from "@/lib/ledger/schema";
import { type BuildJobDeps, buildProjectTraceTurns } from "@/lib/ledger/turns/build-job";
import {
  closeIdleTraceTurns,
  getTraceTurnsCursor,
  listTurnEventHits,
  listTurnEventsPage,
  loadReloadableTurns,
  loadRunTraceTurns,
  writeTurnPage,
} from "@/lib/ledger/turns/queries";
import type { getDb } from "@/lib/platform/db/client";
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
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const TRACE = "a".repeat(32);
const ROOT_ID = "1".repeat(16);
const SESSION = "conv-1";
const T0 = Date.now() - 2 * 3_600_000;

type Db = ReturnType<typeof getDb>;

function span(n: number, overrides: Partial<DecodedSpan> & { attributes: AttrMap }): DecodedSpan {
  return {
    traceId: TRACE,
    spanId: n.toString(16).repeat(16),
    parentSpanId: n === 1 ? null : ROOT_ID,
    name: "span",
    kind: 1,
    startUnixMs: T0 + (n - 1) * 100,
    endUnixMs: T0 + (n - 1) * 100 + 80,
    events: [],
    statusCode: 0,
    resourceAttributes: { "service.name": "order-service" },
    scopeName: "test",
    ...overrides,
  };
}

const inSession = (id: string | null): AttrMap => (id ? { "gen_ai.conversation.id": id } : {});

const workflow = (session: string | null = null, attributes: AttrMap = {}) =>
  span(1, {
    name: "invoke_workflow order-sync",
    endUnixMs: T0 + 4_000,
    attributes: {
      "gen_ai.operation.name": "invoke_workflow",
      "gen_ai.agent.name": "order-sync",
      ...inSession(session),
      ...attributes,
    },
  });
const agent = (session: string | null = null) =>
  span(2, {
    name: "invoke_agent pricing",
    attributes: {
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.agent.name": "pricing",
      ...inSession(session),
    },
  });
const chat = (session: string | null = null, n = 3) =>
  span(n, {
    name: "chat test-model",
    kind: 3,
    attributes: {
      "gen_ai.operation.name": "chat",
      "gen_ai.request.model": "test-model",
      "gen_ai.usage.input_tokens": 10,
      "gen_ai.usage.output_tokens": 5,
      ...inSession(session),
    },
  });
const tool = (session: string | null = null, n = 4) =>
  span(n, {
    name: "execute_tool get_order",
    attributes: {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": "get_order",
      ...inSession(session),
    },
  });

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

interface SendOptions {
  flag?: boolean;
  projectId?: string;
}

/** One export, stored as the traces route stores it. Returns how many builds it asked for. */
async function send(
  db: Db,
  spans: DecodedSpan[],
  { flag = true, projectId = PROJECT_ID }: SendOptions = {},
): Promise<number> {
  let builds = 0;
  const deps = {
    insertEventsWithMetrics: async (_projectId: string, rows: unknown[]) => rows.length,
    insertTraceEvents: (id: string, rows: Parameters<typeof insertTraceEvents>[1]) =>
      insertTraceEvents(id, rows, db),
    insertOtelSpans: (
      id: string,
      rows: Parameters<typeof insertOtelSpans>[1],
      _db: unknown,
      options?: Parameters<typeof insertOtelSpans>[3],
    ) => insertOtelSpans(id, rows, db, options),
    settleRunSessions: (id: string, request: SettleRequest) => settleRunSessions(id, request, db),
    traceTurns: {
      enqueueBuild: async () => {
        builds += 1;
        return null;
      },
      scheduleProjectDrain: () => {},
    },
    agentRunsEnabled: async () => flag,
    agentSpanDedupe: null,
    logError: (message: string, error: unknown) => assert.fail(`${message}: ${String(error)}`),
    captureFailure: () => {},
  } as unknown as PersistSpansDeps;
  const context = { projectId, organization: null, endpoint: "/v1/traces" };
  const stored = await persistDecodedSpans(structuredClone(spans), context, deps);
  assert.ok(stored.ok);
  return builds;
}

async function build(db: Db, { flag = true, projectId = PROJECT_ID }: SendOptions = {}) {
  const deps: Partial<BuildJobDeps> = {
    now: () => new Date(Date.now() + 10_000),
    readsAgentRuns: async () => flag,
    getCursor: (p) => getTraceTurnsCursor(p, db),
    listEvents: (p, since, _db, limit, types) => listTurnEventsPage(p, since, db, limit, types),
    listHits: (ids) => listTurnEventHits(ids, db),
    loadTurns: (p, sessions, keys, reach) => loadReloadableTurns(p, sessions, keys, reach, db),
    loadRunTurns: (p, traceIds, runIds) => loadRunTraceTurns(p, traceIds, runIds, db),
    writePage: (input) => writeTurnPage(input, db),
    closeIdle: (p, before, now) => closeIdleTraceTurns(p, before, now, db),
    enqueueBuild: async () => null,
    enqueueReading: async () => null,
    onBacklogDrained: async () => null,
    onBacklogProgress: async () => null,
    observability: { trackSystemEvent: async () => {} },
    salt: "test-salt",
  };
  await buildProjectTraceTurns(projectId, deps);
}

/** Each export stored, with the build that runs after it. */
async function deliver(db: Db, exports: DecodedSpan[][], options: SendOptions = {}) {
  for (const spans of exports) {
    await send(db, spans, options);
    await build(db, options);
  }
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
