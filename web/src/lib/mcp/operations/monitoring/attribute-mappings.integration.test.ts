import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { type ApproverRights, approverRefusal } from "@/lib/agents/cards/rights";
import { riskClass } from "@/lib/agents/tools/risk";
import { createAttributeMappingIngest } from "@/lib/ingest/attribute-mappings/ingest";
import { previewSessionKeys } from "@/lib/ingest/attribute-mappings/preview";
import { loadAttributeMappings } from "@/lib/ingest/attribute-mappings/store";
import type { PersistSpansDeps } from "@/lib/ingest/otlp/ingest-spans";
import { handleTracesRequest, type TracesHandlerDeps } from "@/lib/ingest/otlp/route-handler";
import { createPiiIngest, type PiiIngestDeps } from "@/lib/ingest/pii/ingest";
import { DEFAULT_PII_SETTINGS } from "@/lib/ingest/pii/settings";
import { persistIngestBatch } from "@/lib/ingest/queue/persist";
import type { ClaimedIngestBatch } from "@/lib/ingest/queue/queries";
import {
  deploymentOver,
  drain,
  envelopeHandler,
  envelopeOf,
  persistDeps,
  SECRET_KEY,
  testQueue,
  tracesRouteDeps,
} from "@/lib/ingest/queue/test-support";
import { traceTurns } from "@/lib/ledger/schema";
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
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { buildRegistry } from "@/lib/mcp/registry";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { listTraces } from "@/lib/synthesis/traces/queries";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import { listSessionList } from "@/lib/synthesis/traces/v2/sessions-list";
import { loadSessionReplay } from "@/lib/views/session-replay/load";
import {
  attributeMappingReadOperations,
  attributeMappingWriteOperations,
} from "./attribute-mappings";
import { defaultPropertyOperationDeps, propertyReadOperations } from "./properties";
import {
  chTable,
  clearTraceData,
  KEY_AUTH,
  type Monitoring,
  monitoring,
  ORG,
  OTHER,
  PROJECT,
  personAuth,
} from "./test-support";

/**
 * The session id attribute of a project, from the operation that sets it to what a person sees: the
 * tool, an OTLP export through the traces route (or the queue), the turn build, the trace summary,
 * the Sessions list and the replay that `get_session` reads. On a real schema.
 */

const KEY = "order_ref";
const OTHER_KEY = "rtl_other";
const TRACE = "a".repeat(32);
const ROOT = "1".repeat(16);
const T0 = Date.now() - 2 * 3_600_000;

type Value = string | number | boolean;
type Attributes = Record<string, Value>;
interface Span {
  n: number;
  name: string;
  attributes: Attributes;
  trace?: string;
  parent?: string | null;
}

const standard = (id: string): Attributes => ({ "gen_ai.conversation.id": id });
const mapped = (id: Value): Attributes => ({ [KEY]: id });
const run = (attributes: Attributes = {}, over: Partial<Span> = {}): Span => ({
  n: 1,
  name: "invoke_agent order-desk",
  attributes: {
    "gen_ai.operation.name": "invoke_agent",
    "gen_ai.agent.name": "order-desk",
    ...attributes,
  },
  parent: null,
  ...over,
});
const tool = (attributes: Attributes = {}, over: Partial<Span> = {}): Span => ({
  n: 2,
  name: "execute_tool get_order",
  attributes: {
    "gen_ai.operation.name": "execute_tool",
    "gen_ai.tool.name": "get_order",
    ...attributes,
  },
  ...over,
});
const chat = (attributes: Attributes = {}, over: Partial<Span> = {}): Span => ({
  n: 3,
  name: "chat test-model",
  attributes: {
    "gen_ai.operation.name": "chat",
    "gen_ai.request.model": "test-model",
    "gen_ai.usage.input_tokens": 10,
    "gen_ai.usage.output_tokens": 5,
    ...attributes,
  },
  ...over,
});
const search = (attributes: Attributes = {}, over: Partial<Span> = {}): Span => ({
  n: 4,
  name: "ratel.search",
  attributes: {
    "ratel.search.query": "find an order",
    "ratel.search.target": "tool",
    ...attributes,
  },
  ...over,
});

const anyValue = (value: Value) =>
  typeof value === "string"
    ? { stringValue: value }
    : typeof value === "boolean"
      ? { boolValue: value }
      : Number.isInteger(value)
        ? { intValue: String(value) }
        : { doubleValue: value };
const keyValues = (attributes: Attributes) =>
  Object.entries(attributes).map(([key, value]) => ({ key, value: anyValue(value) }));
const nanos = (ms: number) => `${ms}000000`;

function otlp(spans: Span[], resource: Attributes = {}): string {
  return JSON.stringify({
    resourceSpans: [
      {
        resource: { attributes: keyValues({ "service.name": "order-service", ...resource }) },
        scopeSpans: [
          {
            scope: { name: "test" },
            spans: spans.map(({ n, name, attributes, trace = TRACE, parent = ROOT }) => ({
              traceId: trace,
              spanId: n.toString(16).repeat(16),
              ...(parent ? { parentSpanId: parent } : {}),
              name,
              kind: 1,
              startTimeUnixNano: nanos(T0 + n * 100),
              endTimeUnixNano: nanos(T0 + n * 100 + 80),
              attributes: keyValues(attributes),
              status: {},
            })),
          },
        ],
      },
    ],
  });
}

let m: Monitoring;
const failedReads: string[] = [];
let readFails = false;
let keyIsAdmin = false;
let clock = 0;

before(async () => {
  m = await monitoring((deps) => [
    // The exports carry real times, so the preview reads a real window.
    ...attributeMappingReadOperations({ ...deps, now: () => new Date() }),
    ...attributeMappingWriteOperations({ ...deps, now: () => new Date() }, async () => keyIsAdmin),
    ...propertyReadOperations(deps, {
      ...defaultPropertyOperationDeps,
      organization: async () => ({ id: ORG }),
    }),
  ]);
  // `monitoring` uses the project and the organization of the queue's test support.
  await m.client.exec(`
    insert into test_event_usage values (0);
    insert into api_keys (id, project_id, key_hash, key_prefix, scopes) values
      (gen_random_uuid(), '${PROJECT}', 'hashed:${SECRET_KEY}', 'rtl_s', '{*}'),
      (gen_random_uuid(), '${OTHER}', 'hashed:${OTHER_KEY}', 'rtl_o', '{*}');
  `);
});
beforeEach(async () => {
  await m.client.exec(`
    delete from project_attribute_mappings; delete from trace_turns; delete from events;
    delete from jobs; update projects set trace_turns_built_through = null;
  `);
  await clearTraceData();
  m.events.length = 0;
  failedReads.length = 0;
  readFails = false;
  attributeMappings = newIngest();
  keyIsAdmin = false;
});
after(() => m.client.close());

/** The mapping read of the routes and the workers. A new one is a new process: it knows nothing. */
const newIngest = () =>
  createAttributeMappingIngest({
    load: async (projectId) => {
      if (readFails) throw new Error("the database is away");
      return loadAttributeMappings(projectId, m.db);
    },
    // Each export comes an hour after the one before: nothing is cached.
    now: () => {
      clock += 3_600_000;
      return clock;
    },
    logError: (message) => failedReads.push(message),
  }).mappings;
let attributeMappings = newIngest();

async function send(
  body: string,
  key = SECRET_KEY,
  over: Partial<TracesHandlerDeps> = {},
): Promise<void> {
  const response = await handleTracesRequest(
    new Request("http://localhost/v1/traces", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body,
    }),
    tracesRouteDeps(deploymentOver(m.client), {
      attributeMappings,
      logError: (message) => failedReads.push(message),
      ...over,
    }),
  );
  assert.ok(response.ok, `${response.status} ${await response.text()}`);
}

async function build(projectId = PROJECT): Promise<void> {
  const { db } = m;
  const deps: Partial<BuildJobDeps> = {
    now: () => new Date(Date.now() + 10_000),
    getCursor: (p) => getTraceTurnsCursor(p, db),
    listEvents: (p, since, _db, limit) => listTurnEventsPage(p, since, db, limit),
    listHits: (ids) => listTurnEventHits(ids, db),
    loadTurns: (p, sessions, keys, reach) => loadReloadableTurns(p, sessions, keys, reach, db),
    loadRunTurns: (p, traceIds, runIds) => loadRunTraceTurns(p, traceIds, runIds, db),
    writePage: (input) => writeTurnPage(input, db),
    closeIdle: (p, idleBefore, now) => closeIdleTraceTurns(p, idleBefore, now, db),
    enqueueBuild: async () => null,
    enqueueReading: async () => null,
    onBacklogDrained: async () => null,
    onBacklogProgress: async () => null,
    observability: { trackSystemEvent: async () => {} },
    salt: "test-salt",
  };
  await buildProjectTraceTurns(projectId, deps);
  await refreshSummaries();
}

/**
 * The summary sweep. It reads a span from ClickHouse once the span is a minute old
 * (`CLICKHOUSE_VISIBILITY_LAG_MS`, on the wall clock): the sweep runs two minutes later.
 */
async function refreshSummaries(): Promise<void> {
  const realNow = Date.now;
  Date.now = () => realNow() + 2 * 60_000;
  try {
    await refreshTraceSummaries({ visibilityLagMs: 0 }, m.db);
  } finally {
    Date.now = realNow;
  }
}

/** Each export stored, with the build and the summary sweep that run after it. */
async function deliver(...exports: string[]): Promise<void> {
  for (const body of exports) {
    await send(body);
    await build();
  }
}

const set = (keys: string[], auth = personAuth(), projectId = PROJECT) =>
  m.call("change_attribute_mapping", { projectId, concept: "session", action: "set", keys }, auth);
const remove = () =>
  m.call(
    "change_attribute_mapping",
    { projectId: PROJECT, concept: "session", action: "remove" },
    personAuth(),
  );
async function mapKey(...keys: string[]): Promise<void> {
  const result = await set(keys.length > 0 ? keys : [KEY]);
  assert.ok(result.ok, JSON.stringify(result));
}

/** One column of the project's rows of a ClickHouse table (`traces`, `spans`, `trace_events`). */
async function column(table: string, sql: string): Promise<(string | null)[]> {
  const rows = await chTable<{ id: string | null }>(
    table,
    `${sql} AS id`,
    `WHERE project_id = '${PROJECT}' ORDER BY 1`,
  );
  return rows.map((row) => row.id);
}
const turns = async (projectId = PROJECT) =>
  (await m.db.select().from(traceTurns))
    .filter((turn) => turn.projectId === projectId)
    .map((turn) => ({ session: turn.sessionId, key: turn.turnKey, tools: turn.invokeCount }));
const sessions = async (projectId = PROJECT) =>
  (
    await listSessionList(
      projectId,
      { filter: "all", now: new Date(Date.now() + 6 * 60_000) },
      m.db as unknown as Parameters<typeof listSessionList>[2],
    )
  ).items.map((item) => item.id);

/** The trace is one turn of `session`, on every surface. */
async function assertSession(session: string, tools: number): Promise<void> {
  assert.deepEqual(await turns(), [{ session, key: `otlp:${TRACE}`, tools }], "one turn");
  assert.deepEqual(await sessions(), [session], "the Sessions list");
  assert.deepEqual(await column("traces", "session_id"), [session], "the summary");
  assert.ok(await loadSessionReplay(PROJECT, session, m.db), "get_session finds the session");
}

test("the mapped key alone makes the session, the same in every store", async () => {
  await mapKey();
  await deliver(otlp([run(mapped("order-1001")), tool(), chat(), search()]));
  await assertSession("order-1001", 1);
  assert.deepEqual(await column("spans", "distinct session_id"), ["order-1001"]);
  // The tool call, the search, the model call and the run.
  assert.deepEqual(
    await column("trace_events", "type || ' ' || session_id"),
    ["agent_run", "invoke_end", "otlp_model_call", "search"].map((type) => `${type} order-1001`),
  );
});

test("with no mapping the key is an attribute and nothing more", async () => {
  await deliver(otlp([run({ ...mapped("order-1001"), ...standard("conv-1") }), tool()]));
  await assertSession("conv-1", 1);
  assert.deepEqual(await column("spans", "distinct session_id"), ["conv-1"]);
  const rows = await chTable<{ n: string }>(
    "spans",
    "count() AS n",
    "WHERE session_key_rank IS NOT NULL",
  );
  assert.equal(Number(rows[0]?.n), 0);
});

test("the mapped key wins over the standard one that a framework sets on each span", async () => {
  await mapKey();
  const conv = standard("conv-1");
  await deliver(otlp([run({ ...conv, ...mapped("order-1001") }), tool(conv), chat(conv)]));
  await assertSession("order-1001", 1);
  assert.deepEqual(await column("spans", "distinct session_id"), ["order-1001"]);
});

const child = () => [
  tool({ ...standard("conv-1"), ...mapped("order-1001") }),
  chat(standard("conv-1")),
];
for (const [order, exports] of [
  ["one export", () => [otlp([run(standard("conv-1")), ...child()])]],
  ["children first", () => [otlp(child()), otlp([run(standard("conv-1"))])]],
  ["root first", () => [otlp([run(standard("conv-1"))]), otlp(child())]],
] as [string, () => string[]][])
  test(`a mapped key on a child wins over the standard id of the root: ${order}`, async () => {
    await mapKey();
    await deliver(...exports());
    await assertSession("order-1001", 1);
    // A resent export changes nothing.
    await deliver(...exports());
    await assertSession("order-1001", 1);
  });

test("both exports stored before the build give the same turn", async () => {
  await mapKey();
  await send(otlp(child()));
  await send(otlp([run(standard("conv-1"))]));
  await build();
  await assertSession("order-1001", 1);
});

test("a root with the mapped key keeps it when a child names another one", async () => {
  await mapKey();
  await deliver(otlp([tool(mapped("order-2"))]), otlp([run(mapped("order-1001"))]));
  await assertSession("order-1001", 1);
});

test("the keys of a mapping are read in their order, across exports too", async () => {
  await mapKey(KEY, "case_ref");
  await deliver(otlp([run({ case_ref: "case-7" })]));
  await assertSession("case-7", 0);
  await deliver(otlp([tool(mapped("order-1001"))]));
  await assertSession("order-1001", 1);
});

test("the resource can carry the key", async () => {
  await mapKey();
  await deliver(otlp([run(standard("conv-1")), tool()], mapped("order-1001")));
  await assertSession("order-1001", 1);
});

test("an instrumentation metadata key can be the session", async () => {
  await mapKey("mastra.metadata.threadId");
  await deliver(otlp([run({ "mastra.metadata.threadId": "thread-9" }), tool()]));
  await assertSession("thread-9", 1);
});

test("a number is read as its text, a value is cut at 256 and a blank one is absent", async () => {
  await mapKey();
  await deliver(otlp([run({ ...mapped(1001), ...standard("conv-1") }), tool(mapped("  "))]));
  await assertSession("1001", 1);
  await send(otlp([run(mapped("x".repeat(300)), { trace: "b".repeat(32) })]));
  assert.deepEqual(
    (await column("spans", "distinct session_id")).sort(),
    ["1001", "x".repeat(256)].sort(),
  );
});

test("a removed mapping: later traces take the standard key again, stored ones stay", async () => {
  await mapKey();
  await deliver(otlp([run({ ...standard("conv-1"), ...mapped("order-1001") })]));
  const removed = await remove();
  assert.ok(removed.ok, JSON.stringify(removed));
  const later = { trace: "b".repeat(32) };
  await deliver(otlp([run({ ...standard("conv-2"), ...mapped("order-1002") }, later)]));
  assert.deepEqual((await sessions()).sort(), ["conv-2", "order-1001"]);
});

test("a set mapping leaves the stored traces as they are", async () => {
  await deliver(otlp([run({ ...standard("conv-1"), ...mapped("order-1001") })]));
  await mapKey();
  await build();
  await assertSession("conv-1", 0);
});

test("the mapping of one project changes no other project", async () => {
  await mapKey();
  const body = otlp([run({ ...standard("conv-1"), ...mapped("order-1001") }), tool()]);
  await send(body);
  await send(body, OTHER_KEY);
  await build();
  await build(OTHER);
  assert.deepEqual(await sessions(), ["order-1001"]);
  assert.deepEqual(await sessions(OTHER), ["conv-1"]);
});

test("a failed read in a process that knows the mapping keeps the sessions right", async () => {
  await mapKey();
  const later = { trace: "b".repeat(32) };
  await deliver(otlp([run({ ...standard("conv-1"), ...mapped("order-1001") })]));
  readFails = true;
  await deliver(otlp([run({ ...standard("conv-2"), ...mapped("order-1002") }, later)]));
  assert.deepEqual((await sessions()).sort(), ["order-1001", "order-1002"]);
  assert.deepEqual(failedReads, ["attribute mapping read failed: the last known mapping stays"]);
});

test("a failed first read stores the spans with the standard key, and is logged", async () => {
  await mapKey();
  readFails = true;
  await deliver(otlp([run({ ...standard("conv-1"), ...mapped("order-1001") }), tool()]));
  await assertSession("conv-1", 1);
  assert.deepEqual(failedReads, ["attribute mapping read failed"]);
});

test("the queue's worker reads the mapping too", async () => {
  await mapKey();
  const deps = persistDeps(deploymentOver(m.client));
  const outcome = await persistIngestBatch(
    {
      id: "44444444-4444-4444-8444-444444444444",
      projectId: PROJECT,
      signal: "traces",
      contentType: "application/json",
      contentEncoding: null,
      body: Buffer.from(otlp([run(standard("conv-1")), ...child()])),
      context: { appendOnly: false },
      attempts: 1,
    } as unknown as ClaimedIngestBatch,
    { ...deps, traces: { ...deps.traces, attributeMappings } },
  );
  assert.equal(outcome.kind, "done");
  await build();
  await assertSession("order-1001", 1);
});

test("the Kafka consumer, and a replay, read the mapping too", async () => {
  await mapKey();
  const deployment = deploymentOver(m.client);
  const queue = testQueue();
  const body = { contentType: "application/json", bytes: Buffer.from(otlp([run(), ...child()])) };
  await queue.publish(envelopeOf("traces", body));
  await drain(queue, envelopeHandler(deployment, { traces: { attributeMappings } }), 1);
  await build();
  await assertSession("order-1001", 1);
});

// --- PII Redaction (ADR-0024) ----------------------------------------------------------------------

const EMAIL = "ana.rios@example.com";
const OTHER_EMAIL = "leo.vidal@example.com";
const TOKEN = /^\[EMAIL_[0-9a-f]{16}\]$/;
/** Redaction on, in the style that tells no two values apart. A new one is a new process. */
const redaction = (over: Partial<PiiIngestDeps> = {}) =>
  createPiiIngest({
    settings: async () => ({
      ...DEFAULT_PII_SETTINGS,
      enabled: true,
      maskStyle: "label",
      salt: "project-salt",
    }),
    available: async () => true,
    now: Date.now,
    secret: () => "test-secret",
    ...over,
  });
/** The stored rows that hold the text, in any column. */
async function rowsWith(text: string): Promise<number> {
  let n = 0;
  for (const table of ["spans", "trace_events"]) {
    const rows = await chTable<{ n: string }>(
      table,
      "count() AS n",
      `WHERE position(formatRow('JSONEachRow', *), '${text}') > 0`,
    );
    n += Number(rows[0]?.n ?? 0);
  }
  return n;
}

for (const [order, exports] of [
  ["one export", [[run(), tool(mapped(EMAIL))]]],
  ["the child first", [[tool(mapped(EMAIL))], [run()]]],
  ["the root first", [[run()], [tool(mapped(EMAIL))]]],
] as const)
  test(`PII Redaction: a mapped value that is an email is one token on the trace: ${order}`, async () => {
    await mapKey();
    for (const spans of exports) {
      await send(otlp([...spans]), SECRET_KEY, { redaction: redaction() });
      await build();
    }
    const [session] = await sessions();
    assert.match(session ?? "", TOKEN);
    await assertSession(session ?? "", 1);
    assert.equal(await rowsWith(EMAIL), 0);
  });

test("PII Redaction: two emails under the mapped key stay two sessions, as under a standard key", async () => {
  await mapKey();
  const trace = (n: number) => n.toString(16).repeat(32);
  const over = { redaction: redaction() };
  await send(otlp([run(mapped(EMAIL), { trace: trace(1) })]), SECRET_KEY, over);
  await send(otlp([run(mapped(OTHER_EMAIL), { trace: trace(2) })]), SECRET_KEY, over);
  // The same person in a trace that has the standard key only.
  await send(otlp([run(standard(EMAIL), { trace: trace(3) })]), SECRET_KEY, over);
  const ids = await column("trace_events", "trace_id || ' ' || session_id");
  const [first, second, third] = ids.map((id) => id?.split(" ")[1]);
  assert.match(first ?? "", TOKEN);
  assert.match(second ?? "", TOKEN);
  assert.notEqual(first, second);
  assert.equal(third, first);
});

test("PII Redaction: a number under the mapped key is a token too", async () => {
  await mapKey("customer.phone");
  await send(otlp([run({ "customer.phone": 612345678 }), tool()]), SECRET_KEY, {
    redaction: redaction(),
  });
  await build();
  const [session] = await sessions();
  assert.match(session ?? "", /^\[PHONE_[0-9a-f]{16}\]$/);
  await assertSession(session ?? "", 1);
  assert.equal(await rowsWith("612345678"), 0);
});

test("PII Redaction: a mapped value with no personal data stays as it is", async () => {
  await mapKey();
  await send(otlp([run(mapped("order-1001")), tool()]), SECRET_KEY, { redaction: redaction() });
  await build();
  await assertSession("order-1001", 1);
});

test("PII Redaction and the mapping each keep their own rule when their read fails", async () => {
  await mapKey();
  // No mapping known: the standard key gives the session, and the value is still masked.
  readFails = true;
  await send(otlp([run({ ...mapped(EMAIL), ...standard("conv-1") })]), SECRET_KEY, {
    redaction: redaction(),
  });
  assert.deepEqual(await column("spans", "session_id"), ["conv-1"]);
  assert.equal(await rowsWith(EMAIL), 0);
  assert.deepEqual(failedReads, ["attribute mapping read failed"]);

  // The switch of PII Redaction cannot be read: nothing of the export is stored.
  readFails = false;
  await clearTraceData();
  const away = async () => {
    throw new Error("the database is away");
  };
  await assert.rejects(
    send(otlp([run(mapped(EMAIL))]), SECRET_KEY, { redaction: redaction({ available: away }) }),
  );
  assert.deepEqual(await column("spans", "session_id"), []);
});

test("PII Redaction: a preview over masked values says that its counts are not those of new traces", async () => {
  const trace = (n: number) => n.toString(16).padStart(32, "0");
  const spans = [1, 2, 3, 4, 5, 6].map((n) =>
    run(mapped(`user-${n}@example.com`), { trace: trace(n) }),
  );
  await send(otlp(spans), SECRET_KEY, { redaction: redaction() });
  const masked = await previewSessionKeys(PROJECT, [KEY], { db: m.db });
  assert.deepEqual(
    masked.warnings.map((warning) => warning.code),
    ["masked_values"],
    "not one_session: the key is no constant",
  );
  assert.match(masked.warnings[0]?.message ?? "", /6 of the 6 traces/);

  // Once the key is mapped its new values are tokens, and the preview counts them.
  await clearTraceData();
  await mapKey();
  await send(otlp(spans), SECRET_KEY, { redaction: redaction() });
  const tokens = await previewSessionKeys(PROJECT, [KEY], { db: m.db });
  assert.equal(tokens.mapped.sessions, 6);
  assert.deepEqual(
    tokens.warnings.map((warning) => warning.code),
    ["one_trace_per_session"],
  );
});

test("list_traces finds the runs of a mapped session by its id", async () => {
  await mapKey();
  await deliver(otlp([run({ ...standard("conv-1"), ...mapped("order-1001") })]));
  const found = async (conversation: string) =>
    (await listTraces(PROJECT, { conversation }, m.db)).items.map((trace) => trace.traceId);
  assert.deepEqual(await found("order-1001"), [TRACE]);
  assert.deepEqual(await found("order-1"), []);
});

test("a call that the Ratel SDK sent too is still counted one time", async () => {
  await mapKey();
  // The SDK knows the standard id of the session, not the project's key.
  await seedTraceEvents([
    {
      id: randomUUID(),
      projectId: PROJECT,
      type: "invoke_end",
      sessionId: "conv-1",
      occurredAt: new Date(T0 + 200),
      clientEventId: "sdk-1",
      ingestSource: "runtime",
      toolId: "get_order",
      payload: {},
    },
  ]);
  await send(otlp([run({ ...standard("conv-1"), ...mapped("order-1001") }), tool()]));
  assert.deepEqual(await column("trace_events", "type || ' ' || session_id"), [
    "agent_run order-1001",
    "invoke_end conv-1",
  ]);
});

test("no log line holds a value of the mapped key", async () => {
  await mapKey();
  const lines: string[] = [];
  await send(otlp([run(mapped("order-1001")), tool()]), SECRET_KEY, {
    ingestLog: {
      sink: { info: (fields, message) => lines.push(JSON.stringify([fields, message])) },
      lookupLabels: async () => null,
    },
  });
  assert.equal(lines.length, 2);
  assert.match(lines.join(), /"has_session":true/);
  assert.doesNotMatch(lines.join(), /order-1001/);
});

interface Preview {
  summary: string;
  keys: string[];
  rows: { key: string; traces: number; share: number; state: string }[];
  preview: {
    tracesRead: number;
    sampled: boolean;
    mapped: { traces: number; share: number; sessions: number };
    current: { traces: number; sessions: number };
    tracesWithAnotherSession: number;
    tracesWithANewSession: number;
    warnings: { code: string }[];
  };
}
const preview = (...keys: string[]) =>
  m.data<Preview>("get_attribute_mapping", { concept: "session", keys });
/** `count` traces with one run each. */
const manyTraces = (count: number, attributes: (n: number) => Attributes) =>
  otlp(
    Array.from({ length: count }, (_, n) =>
      run(attributes(n), { trace: (n + 1).toString(16).padStart(32, "0") }),
    ),
  );
const codes = ({ preview: { warnings } }: Preview) => warnings.map(({ code }) => code);

test("a preview says what the key would make of the stored traces, and changes nothing", async () => {
  await send(
    manyTraces(10, (n) => ({
      ...(n < 8 ? mapped(`order-${n % 4}`) : {}),
      ...(n < 6 ? standard(`conv-${n}`) : {}),
    })),
  );
  const read = await preview(KEY);
  assert.deepEqual(read.keys, [], "no mapping is active");
  assert.deepEqual(read.rows, [
    {
      id: KEY,
      key: KEY,
      order: 1,
      holds: "Session id",
      state: "preview",
      traces: 8,
      share: 0.8,
    },
  ]);
  assert.equal(read.preview.tracesRead, 10);
  assert.equal(read.preview.sampled, false);
  assert.deepEqual(read.preview.mapped, {
    traces: 8,
    share: 0.8,
    sessions: 4,
    tracesPerSession: { average: 2, largest: 2 },
  });
  assert.equal(read.preview.current.traces, 6);
  assert.equal(read.preview.current.sessions, 6);
  assert.equal(read.preview.tracesWithAnotherSession, 6);
  assert.equal(read.preview.tracesWithANewSession, 2);
  assert.deepEqual(codes(read), []);
  assert.match(read.summary, /^Preview of order_ref on 10 recent traces: 8 traces .* 4 sessions/);
  assert.doesNotMatch(JSON.stringify(read), /order-0|conv-0/, "counts only");
  assert.deepEqual(await loadAttributeMappings(PROJECT, m.db), {});
});

test("a preview warns about each key that makes poor sessions", async () => {
  const cases: [string, number, (n: number) => Attributes, string[]][] = [
    ["an id of a request", 10, (n) => mapped(`request-${n}`), ["one_trace_per_session"]],
    ["a constant", 10, () => mapped("production"), ["one_session"]],
    ["a rare key", 10, (n): Attributes => (n < 2 ? mapped("order-1") : {}), ["few_traces"]],
    ["a key of no span", 3, () => ({}), ["key_not_seen"]],
  ];
  for (const [name, count, attributes, expected] of cases) {
    await clearTraceData();
    await send(manyTraces(count, attributes));
    assert.deepEqual(codes(await preview(KEY)), expected, name);
  }
});

test("a preview with a warning tells the agent to get the user's answer before it asks for the change", async () => {
  const hint = async () => {
    const read = await m.call("get_attribute_mapping", { concept: "session", keys: [KEY] });
    assert.ok(read.ok, JSON.stringify(read));
    return read.hint ?? "";
  };
  await send(manyTraces(10, (n) => mapped(`request-${n}`)));
  assert.match(await hint(), /each warning.*Wait for the answer.*change_attribute_mapping/);
  await clearTraceData();
  await send(manyTraces(10, (n) => mapped(`order-${n % 4}`)));
  assert.doesNotMatch(await hint(), /warning/);
});

test("a preview counts a trace with two values one time, under the best key", async () => {
  await send(otlp([run(mapped("order-1001")), tool(mapped("order-2")), chat({ case_ref: "c" })]));
  const read = await preview("case_ref", KEY);
  assert.deepEqual(codes(read), []);
  assert.deepEqual(
    read.rows.map(({ key, traces }) => [key, traces]),
    [
      ["case_ref", 1],
      [KEY, 1],
    ],
  );
  assert.deepEqual(codes(await preview(KEY)), ["several_values"]);
  // One wrong key of two is named.
  assert.deepEqual(codes(await preview("case_ref", "wrong_ref")), ["key_not_seen"]);
});

test("a preview reads numbers, and the traces of its own project only", async () => {
  await send(otlp([run(mapped(1001))]));
  await send(
    manyTraces(4, () => mapped("order-9")),
    OTHER_KEY,
  );
  const read = await preview(KEY);
  assert.equal(read.preview.tracesRead, 1);
  assert.equal(read.preview.mapped.sessions, 1);
});

test("a bounded preview says that it read a sample", async () => {
  await send(manyTraces(6, (n) => mapped(`order-${n % 2}`)));
  const now = new Date();
  const all = await previewSessionKeys(PROJECT, [KEY], { db: m.db, now });
  assert.deepEqual([all.tracesRead, all.sampled], [6, false]);
  for (const limits of [{ traces: 4 }, { recentSpans: 4 }, { spans: 4 }]) {
    const some = await previewSessionKeys(PROJECT, [KEY], { db: m.db, now, limits });
    assert.equal(some.sampled, true, JSON.stringify(limits));
    assert.ok(some.tracesRead < 6);
  }
});

test("only an organization admin changes a mapping; anyone who reads the project sees it", async () => {
  for (const auth of [personAuth("member"), KEY_AUTH]) {
    const refused = await set([KEY], auth);
    assert.equal(!refused.ok && refused.error, "forbidden");
  }
  const foreign = await set([KEY], personAuth("admin", "99999999-9999-4999-8999-999999999999"));
  assert.ok(!foreign.ok);
  assert.deepEqual(m.events, []);

  await mapKey(KEY);
  assert.deepEqual(m.events, [
    {
      event: "project_settings_updated",
      fields: {
        project_id: PROJECT,
        organization_id: ORG,
        field: "attribute_mappings",
        action: "set",
        concept: "session",
        surface: "mcp",
      },
    },
  ]);
  const read = await m.call("get_attribute_mapping", { concept: "session" }, KEY_AUTH);
  assert.ok(read.ok);
  assert.deepEqual((read.data as { keys: string[] }).keys, [KEY]);
  const listed = await m.data<{ summary: string; mappings: unknown }>("list_trace_properties");
  assert.deepEqual(listed.mappings, [{ concept: "session", keys: [KEY] }]);
  assert.match(listed.summary, /session.*order_ref/);
});

test("a full-access key changes it where only an admin can make such a key (open source)", async () => {
  keyIsAdmin = true;
  assert.ok((await set([KEY], KEY_AUTH)).ok);
  const narrow = await set([KEY], { ...KEY_AUTH, scopes: ["mcp:write"] } as McpAuthContext);
  assert.equal(!narrow.ok && narrow.error, "forbidden");
});

test("the Ratel agent previews alone, and changes only what an admin approves", async () => {
  const agent: McpAuthContext = {
    kind: "project-agent",
    projectId: PROJECT,
    organization: { id: ORG, slug: "acme", effectivePlan: "" },
  };
  const operations = [
    ...attributeMappingReadOperations(m.deps),
    ...attributeMappingWriteOperations(m.deps, async () => false),
  ];
  const [read, write] = operations;
  assert.ok(read && write);
  assert.deepEqual([riskClass(read), riskClass(write)], ["read", "act"]);
  // An accepted call runs with the agent's identity, after the check of its approver.
  const call = {
    projectId: PROJECT,
    organizationId: ORG,
    action: {
      operationId: "change_attribute_mapping",
      params: { concept: "session", action: "set", keys: [KEY] },
    },
  };
  const refusalFor = (approver: ApproverRights) =>
    approverRefusal(call, approver, { registry: buildRegistry(operations), organization: null });
  assert.match(
    (await refusalFor({ kind: "member", role: "member" })) ?? "",
    /Only organization admins/,
  );
  assert.match((await refusalFor({ kind: "api-key", scopes: ["*"] })) ?? "", /Only organization/);
  assert.equal(await refusalFor({ kind: "member", role: "admin" }), null);
  const applied = await m.call(call.action.operationId, call.action.params, agent);
  assert.ok(applied.ok, JSON.stringify(applied));
  assert.deepEqual(await loadAttributeMappings(PROJECT, m.db), { session: [KEY] });
});

test("a key that can hold no session id is refused, with the reason", async () => {
  const refusals: [string[], RegExp][] = [
    [[], /at least one key/],
    [["a", "b", "c", "d"], /at most 3 keys/],
    [["order ref"], /letters, digits/],
    [["x".repeat(101)], /at most 100 characters/],
    [["constructor"], /reserved/],
    [["gen_ai.conversation.id"], /Ratel reads/],
    [["ratel.anything"], /Ratel reads/],
    [["app.api_key"], /credential/],
    [["session_token"], /credential/],
    [["input.value"], /content/],
    [["app.prompt"], /content/],
    [["client.address"], /location/],
    [["geo.country.iso_code"], /location/],
    [[KEY, KEY], /two times/],
  ];
  for (const [keys, message] of refusals) {
    const refused = await set(keys);
    assert.equal(!refused.ok && refused.error, "invalid_params", keys.join());
    assert.match(refused.ok ? "" : refused.message, message);
  }
  assert.deepEqual(await loadAttributeMappings(PROJECT, m.db), {});
  const misplaced = await m.call(
    "change_attribute_mapping",
    { projectId: PROJECT, concept: "session", action: "remove", keys: [KEY] },
    personAuth(),
  );
  assert.equal(!misplaced.ok && misplaced.error, "invalid_params");
});

test("a set is stored when the check of the stored traces fails, and says so", async (t) => {
  // The check reads the stored spans from ClickHouse: its reads fail for this test.
  const client = await telemetryReadClient();
  t.mock.method(client, "query", () => Promise.reject(new Error("canceling statement")));
  const registry = buildRegistry(attributeMappingWriteOperations(m.deps, async () => false));
  const result = await dispatchOperation(
    "change_attribute_mapping",
    { projectId: PROJECT, concept: "session", action: "set", keys: [KEY] },
    {
      contentOptIn: async () => true,
      registry,
      auth: personAuth(),
      projectOwner: async () => ({ organizationId: ORG }),
    },
  );
  t.mock.restoreAll();
  assert.ok(result.ok, JSON.stringify(result));
  const { warnings } = result.data as { warnings: { code: string }[] };
  assert.deepEqual(
    warnings.map(({ code }) => code),
    ["not_checked"],
  );
  assert.deepEqual(await loadAttributeMappings(PROJECT, m.db), { session: [KEY] });
});

test("a set says when it applies, and warns about a key that no stored span has", async () => {
  const result = await set([KEY]);
  assert.ok(result.ok);
  const data = result.data as {
    summary: string;
    keys: string[];
    previousKeys: string[];
    applies: { withinSeconds: number; storedTraces: string };
    warnings: { code: string }[];
  };
  assert.deepEqual(data.keys, [KEY]);
  assert.deepEqual(data.previousKeys, []);
  assert.equal(data.applies.withinSeconds, 60);
  assert.equal(data.applies.storedTraces, "unchanged");
  assert.deepEqual(
    data.warnings.map(({ code }) => code),
    ["key_not_seen"],
  );
  const none = await remove();
  assert.ok(none.ok);
  assert.deepEqual((none.data as { keys: string[]; previousKeys: string[] }).previousKeys, [KEY]);
  m.events.length = 0;
  assert.ok((await remove()).ok, "a second remove changes nothing");
  assert.deepEqual(m.events, []);
});

/* ------------------------------- decisions -------------------------------- */

const RELEVANCE = {
  name: "Item relevance",
  input: "desk.sift.seen",
  removed: "desk.sift.out",
  skipped: "desk.sift.passed",
  duration_ms: "desk.sift.ms",
  after_tool: "get_order",
};
const SIFTED: Attributes = {
  "desk.sift.seen": 8,
  "desk.sift.out": 3,
  "desk.sift.passed": 0,
  "desk.sift.ms": 655,
};
const decide = (params: Record<string, unknown>, auth = personAuth(), projectId = PROJECT) =>
  m.call("change_attribute_mapping", { projectId, concept: "decision", ...params }, auth);
async function replay(session = "conv-1", projectId = PROJECT) {
  const loaded = await loadSessionReplay(projectId, session, m.db);
  assert.ok(loaded);
  return loaded.timeline.steps;
}
const kindsOf = (steps: Awaited<ReturnType<typeof replay>>) => steps.map((step) => step.kind);

test("a decision mapping shows the step on a stored trace at once, and its removal hides it", async () => {
  await deliver(otlp([run({ ...standard("conv-1"), ...SIFTED }), tool(), chat()]));
  const before = await replay();
  assert.deepEqual(kindsOf(before), ["turn", "tool_call", "model_call"]);

  const result = await decide({ action: "set", decision: RELEVANCE });
  assert.ok(result.ok, JSON.stringify(result));
  const steps = await replay();
  assert.deepEqual(kindsOf(steps), ["turn", "tool_call", "decision", "model_call"]);
  const step = steps[2];
  assert.ok(step?.kind === "decision");
  assert.deepEqual(
    [step.decision.name, step.decision.outcome, step.decision.kept, step.decision.removed],
    ["Item relevance", "applied", 5, 3],
  );
  assert.deepEqual([step.at, step.tookMs], [null, 655]);
  assert.deepEqual(step.placed, { by: "tool", tool: "get_order", calls: 1 });

  const removed = await decide({ action: "remove", name: "Item relevance" });
  assert.ok(removed.ok, JSON.stringify(removed));
  assert.deepEqual(await replay(), before);
});

test("PII Redaction keeps the numbers of a decision, so the step is the same", async () => {
  await send(otlp([run({ ...standard("conv-1"), ...SIFTED }), tool()]), SECRET_KEY, {
    redaction: redaction(),
  });
  await build();
  assert.ok((await decide({ action: "set", decision: RELEVANCE })).ok);
  const step = (await replay()).find((item) => item.kind === "decision");
  assert.ok(step?.kind === "decision");
  assert.deepEqual([step.decision.input, step.decision.removed, step.tookMs], [8, 3, 655]);
});

test("a decision mapping is of one project, and leaves the session mapping alone", async () => {
  await mapKey();
  assert.ok((await decide({ action: "set", decision: RELEVANCE })).ok);
  const { name, after_tool: afterTool, ...fields } = RELEVANCE;
  const stored = { name, fields, afterTool };
  assert.deepEqual(await loadAttributeMappings(PROJECT, m.db), {
    session: [KEY],
    decision: [stored],
  });
  assert.deepEqual(await loadAttributeMappings(OTHER, m.db), {});
  assert.ok((await remove()).ok);
  assert.deepEqual(await loadAttributeMappings(PROJECT, m.db), { decision: [stored] });
});

test("a set with the same name replaces the decision, another name adds one", async () => {
  assert.ok((await decide({ action: "set", decision: RELEVANCE })).ok);
  assert.ok((await decide({ action: "set", decision: { name: "Order", kept: "desk.kept" } })).ok);
  assert.ok(
    (await decide({ action: "set", decision: { name: "Item relevance", input: "desk.n" } })).ok,
  );
  const { decision } = await loadAttributeMappings(PROJECT, m.db);
  assert.deepEqual(
    decision?.map((item) => [item.name, item.fields]),
    [
      ["Item relevance", { input: "desk.n" }],
      ["Order", { kept: "desk.kept" }],
    ],
  );
  for (let n = 0; n < 3; n++)
    assert.ok((await decide({ action: "set", decision: { name: `d${n}`, input: "desk.n" } })).ok);
  const sixth = await decide({ action: "set", decision: { name: "d9", input: "desk.n" } });
  assert.match(sixth.ok ? "" : sixth.message, /at most 5 decisions/);
});

test("a decision mapping is an admin's, and a param of the other concept is refused", async () => {
  const member = await decide({ action: "set", decision: RELEVANCE }, personAuth("member"));
  assert.equal(!member.ok && member.error, "forbidden");
  const refusals: [Record<string, unknown>, RegExp][] = [
    [{ action: "set" }, /Pass decision/],
    [{ action: "set", keys: [KEY] }, /concept session only/],
    [{ action: "set", decision: RELEVANCE, name: "Other" }, /name goes with action remove/],
    [{ action: "remove" }, /Pass the name/],
    [{ action: "remove", name: "unknown" }, /No decision mapping has the name/],
    [{ action: "set", decision: { name: "d", input: "gen_ai.usage.input_tokens" } }, /Ratel reads/],
    [{ action: "set", decision: { name: "d", input: "app.api_key" } }, /credential/],
    [{ action: "set", decision: { name: "d", threshold: "desk.cut" } }, /at least one/],
  ];
  for (const [params, message] of refusals) {
    const refused = await decide(params);
    assert.equal(!refused.ok && refused.error, "invalid_params", JSON.stringify(params));
    assert.match(refused.ok ? "" : refused.message, message);
  }
  const session = await m.call(
    "change_attribute_mapping",
    { projectId: PROJECT, concept: "session", action: "set", keys: [KEY], decision: RELEVANCE },
    personAuth(),
  );
  assert.equal(!session.ok && session.error, "invalid_params");
  assert.deepEqual(await loadAttributeMappings(PROJECT, m.db), {});
});

test("a decision preview reads the stored traces as the replay would, and changes nothing", async () => {
  const trace = (n: number) => ({ trace: n.toString(16).padStart(32, "0") });
  await send(
    otlp([
      run(SIFTED, trace(1)),
      tool({}, trace(1)),
      run({ "desk.sift.passed": 1 }, trace(2)),
      run({}, trace(3)),
      run({}, trace(4)),
    ]),
  );
  const read = await m.data<{
    summary: string;
    decisions: unknown[];
    rows: { key: string; holds: string; traces: number }[];
    preview: {
      tracesRead: number;
      decisions: Record<string, number>;
      positions: Record<string, number>;
      warnings: { code: string }[];
    };
  }>("get_attribute_mapping", { concept: "decision", decision: RELEVANCE });
  assert.deepEqual(read.decisions, [], "no mapping is active");
  assert.equal(read.preview.tracesRead, 4);
  assert.deepEqual(read.preview.decisions, {
    traces: 2,
    share: 0.5,
    steps: 2,
    applied: 1,
    skipped: 1,
    timeout: 0,
    error: 0,
    unknown: 0,
  });
  assert.deepEqual(read.preview.positions, { ownTime: 0, afterTool: 1, chosen: 1 });
  assert.deepEqual(
    read.preview.warnings.map(({ code }) => code),
    ["tool_not_called"],
  );
  assert.deepEqual(
    read.rows.map((row) => [row.key, row.holds, row.traces]),
    [
      ["desk.sift.seen", "Item relevance: input", 1],
      ["desk.sift.out", "Item relevance: removed", 1],
      ["desk.sift.ms", "Item relevance: duration_ms", 1],
      ["desk.sift.passed", "Item relevance: skipped", 2],
    ],
  );
  assert.match(read.summary, /2 traces would show the step \(50%\): 1 applied, 1 skipped/);
  assert.deepEqual(await loadAttributeMappings(PROJECT, m.db), {});
});
