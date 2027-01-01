import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { TraceMeteringPort } from "@/lib/contracts/trace-metering";
import { type PersistSpansDeps, persistDecodedSpans } from "@/lib/ingest/otlp/ingest-spans";
import { insertEventsWithMetrics, insertOtelSpans } from "@/lib/ingest/otlp/queries";
import { type SettleRequest, settleRunSessions } from "@/lib/ingest/otlp/run-sessions";
import type { DecodedSpan } from "@/lib/ingest/otlp/types";
import { readTraceEvents, TRACE_EVENT_COLUMNS } from "@/lib/ingest/trace-events/clickhouse-read";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import { traceTurns } from "@/lib/ledger/schema";
import {
  agent,
  build,
  chat,
  type Db,
  SESSION,
  span,
  TRACE,
  tool,
  workflow,
} from "@/lib/ledger/turns/run-sessions-test-support";
import {
  reanalyzeStoredTraces,
  type TraceReanalysisDeps,
} from "@/lib/ledger/turns/trace-reanalysis";
import { chTestCommand, chTestRows, clearTraceTables } from "@/lib/platform/clickhouse/test-rows";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { Organization } from "@/lib/platform/organizations";

/**
 * The reanalysis of a stored trace, against ingest itself: the same trace is analyzed at ingest
 * in one project, and stored as ingested-only then reanalyzed in another. Both must end with the
 * same ledger rows and the same turns.
 *
 * Approved differences (columns left out of the comparison):
 * - `id` and `project_id`: row ids are derived from the project, so they differ by design.
 * - The turn key of a run (`otlp-run:<row id>`), for the same reason.
 * - `received_at`: a reanalyzed row is received when it is reanalyzed, so that the turn build,
 *   which reads by `received_at` cursor, reads it.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const ANALYZED = "11111111-1111-4111-8111-111111111111";
const SKIPPED = "33333333-3333-4333-8333-333333333333";
const OTHER_TRACE = "b".repeat(32);

const organization = { id: ORGANIZATION_ID, name: "Acme", slug: "acme" } as unknown as Organization;

async function setup(): Promise<Db> {
  // The spans and the events are stored in ClickHouse: every test starts with empty tables.
  await clearTraceTables();
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${ANALYZED}', '${ORGANIZATION_ID}', 'Analyzed', 'analyzed'),
      ('${SKIPPED}', '${ORGANIZATION_ID}', 'Skipped', 'skipped');
  `);
  return drizzle(client, { schema }) as unknown as Db;
}

/** A model call that asks the gateway to search, and the SDK's own search span. */
const searchingChat = () =>
  span(5, {
    name: "chat test-model",
    kind: 3,
    attributes: {
      "gen_ai.operation.name": "chat",
      "gen_ai.request.model": "test-model",
      "gen_ai.usage.input_tokens": 12,
      "gen_ai.usage.output_tokens": 4,
      "gen_ai.input.messages": JSON.stringify([
        { role: "user", parts: [{ type: "text", content: "find an order tool" }] },
      ]),
      "gen_ai.output.messages": JSON.stringify([
        {
          role: "assistant",
          parts: [
            {
              type: "tool_call",
              id: "call-1",
              name: "search_capabilities",
              arguments: { query: "look up an order" },
            },
          ],
        },
      ]),
      "gen_ai.conversation.id": SESSION,
    },
  });
const ratelSearch = () =>
  span(6, {
    name: "ratel.search",
    scopeName: "@ratel-ai/sdk",
    attributes: {
      "ratel.search.query": "refund an order",
      "ratel.search.target": "tool",
      "ratel.search.top_k": 5,
      "ratel.search.hit_count": 2,
      "ratel.origin": "agent",
    },
  });

/** One agent trace with every kind of analysis row, and a second trace of the same export. */
const exportSpans = (): DecodedSpan[] => [
  workflow(SESSION),
  agent(),
  chat(),
  tool(),
  searchingChat(),
  ratelSearch(),
  { ...tool(SESSION, 7), traceId: OTHER_TRACE, parentSpanId: null },
];

interface Recorder {
  builds: number;
}

function ingestDeps(
  db: Db,
  recorder: Recorder,
  ingestedOnly: ReadonlySet<string>,
  sessionKeys: readonly string[],
): PersistSpansDeps {
  const traceMetering: Pick<TraceMeteringPort, "meterTraceBatch"> = {
    meterTraceBatch: async (_scope, spansByTrace) =>
      new Map(
        [...spansByTrace.keys()].map((traceId) => [
          traceId,
          ingestedOnly.has(traceId) ? "ingested_only" : "analyzed",
        ]),
      ),
  };
  return {
    insertEventsWithMetrics: (id: string, rows: Parameters<typeof insertEventsWithMetrics>[1]) =>
      insertEventsWithMetrics(id, rows, db as never),
    insertTraceEvents: (id: string, rows: Parameters<typeof insertTraceEvents>[1]) =>
      insertTraceEvents(id, rows, db),
    insertOtelSpans: (
      id: string,
      rows: Parameters<typeof insertOtelSpans>[1],
      _db: unknown,
      options?: Parameters<typeof insertOtelSpans>[3],
    ) => insertOtelSpans(id, rows, db, options),
    settleRunSessions: (id: string, request: SettleRequest) => settleRunSessions(id, request, db),
    traceTurns: traceTurnsOf(recorder),
    traceMetering,
    agentSpanDedupe: null,
    attributeMappings: async () => ({ session: [...sessionKeys] }),
    logError: (message: string, error: unknown) => assert.fail(`${message}: ${String(error)}`),
    captureFailure: () => {},
  } as unknown as PersistSpansDeps;
}

const traceTurnsOf = (recorder: Recorder) => ({
  enqueueBuild: async () => {
    recorder.builds += 1;
    return null;
  },
  scheduleProjectDrain: () => {},
});

async function ingest(
  db: Db,
  projectId: string,
  ingestedOnly: ReadonlySet<string> = new Set(),
  {
    spans = exportSpans(),
    sessionKeys = [],
  }: { spans?: DecodedSpan[]; sessionKeys?: string[] } = {},
): Promise<Recorder> {
  const recorder = { builds: 0 };
  const stored = await persistDecodedSpans(
    structuredClone(spans),
    { projectId, organization, endpoint: "/v1/traces", meterTraces: ingestedOnly.size > 0 },
    ingestDeps(db, recorder, ingestedOnly, sessionKeys),
  );
  assert.ok(stored.ok);
  return recorder;
}

function reanalysisDeps(db: Db, recorder: Recorder): TraceReanalysisDeps {
  return {
    db,
    traceTurns: traceTurnsOf(recorder),
    logError: (message, error) => assert.fail(`${message}: ${String(error)}`),
    captureFailure: () => {},
  };
}

/** The stored trace events of a project (in ClickHouse), every column. */
async function storedEvents(db: Db, projectId: string) {
  const ids = await chTestRows<{ id: string }>(
    `SELECT id FROM trace_events FINAL WHERE project_id = '${projectId}'`,
  );
  return readTraceEvents(db, projectId, { ids: ids.map((row) => row.id) }, TRACE_EVENT_COLUMNS);
}

/** The ledger rows of a project, without the columns that differ by design. */
async function ledgerRows(db: Db, projectId: string) {
  const rows = await storedEvents(db, projectId);
  return rows
    .map(({ id: _id, projectId: _project, receivedAt: _received, ...row }) => row)
    .sort((a, b) => `${a.type}|${a.clientEventId}`.localeCompare(`${b.type}|${b.clientEventId}`));
}

async function turnsOf(db: Db, projectId: string) {
  return (await db.select().from(traceTurns).where(eq(traceTurns.projectId, projectId)))
    .map((turn) => ({
      session: turn.sessionId,
      // A run's turn is keyed by its row id, which is derived from the project.
      key: turn.turnKey.replace(/^otlp-run:.*/, "otlp-run:<run row id>"),
      tools: turn.invokeCount,
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

test("a skipped trace, reanalyzed, has the rows and turns of the same trace analyzed at ingest", async () => {
  const db = await setup();
  await ingest(db, ANALYZED);
  await ingest(db, SKIPPED, new Set([TRACE]));

  const analyzed = await ledgerRows(db, ANALYZED);
  const types = new Set(analyzed.map((row) => row.type));
  for (const type of ["agent_run", "gateway_search", "search", "invoke_end", "otlp_model_call"])
    assert.ok(types.has(type), `the analyzed trace has a ${type} row`);
  // Before: only the other trace of the export is analyzed.
  assert.ok((await ledgerRows(db, SKIPPED)).every((row) => row.traceId === OTHER_TRACE));

  const recorder = { builds: 0 };
  const result = await reanalyzeStoredTraces(SKIPPED, [TRACE], reanalysisDeps(db, recorder));

  assert.deepEqual(await ledgerRows(db, SKIPPED), analyzed);
  assert.equal(result.traces, 1);
  assert.ok(result.rows > 0);
  assert.ok(recorder.builds > 0, "the turn build is queued");

  await build(db, { projectId: ANALYZED });
  await build(db, { projectId: SKIPPED });
  const turns = await turnsOf(db, ANALYZED);
  assert.ok(turns.length > 0);
  assert.deepEqual(await turnsOf(db, SKIPPED), turns);
});

test("a failed tool call keeps its error words, as at ingest", async () => {
  const db = await setup();
  const failed = (n: number, words: Partial<DecodedSpan>) => ({
    ...tool(SESSION, n),
    statusCode: 2,
    ...words,
  });
  const spans = [
    workflow(SESSION),
    agent(),
    failed(4, { statusMessage: "Order 7 is locked" }),
    failed(7, {
      events: [
        {
          name: "exception",
          timeUnixMs: tool().startUnixMs,
          attributes: { "exception.type": "NotFound", "exception.message": "No order 8" },
        },
      ],
    }),
  ];
  await ingest(db, ANALYZED, new Set(), { spans });
  await ingest(db, SKIPPED, new Set([TRACE]), { spans });

  await reanalyzeStoredTraces(SKIPPED, [TRACE], reanalysisDeps(db, { builds: 0 }));

  const analyzed = await ledgerRows(db, ANALYZED);
  assert.match(JSON.stringify(analyzed), /Order 7 is locked/);
  assert.match(JSON.stringify(analyzed), /No order 8/);
  assert.deepEqual(await ledgerRows(db, SKIPPED), analyzed);
});

test("a stored span whose error words hold a key gives rows without it", async () => {
  const db = await setup();
  const text = `401 sk-ant-${"k".repeat(40)} refused`;
  await ingest(db, SKIPPED, new Set([TRACE]), {
    spans: [workflow(SESSION), agent(), { ...tool(SESSION, 4), statusCode: 2 }],
  });
  // As a row stored before ingest masked these words.
  await chTestCommand(`ALTER TABLE spans UPDATE status_message = '${text}'
    WHERE status_code = 2 SETTINGS mutations_sync = 2`);

  await reanalyzeStoredTraces(SKIPPED, [TRACE], reanalysisDeps(db, { builds: 0 }));

  const rows = JSON.stringify(await ledgerRows(db, SKIPPED));
  assert.match(rows, /401 \[API_KEY\] refused/);
  assert.doesNotMatch(rows, /kkkk/);
});

test("a session that the project's own key gave is kept, as at ingest", async () => {
  const db = await setup();
  // The run names its session with the project's second key, a tool span with its first.
  const spans = exportSpans().map((span) => {
    const { "gen_ai.conversation.id": _session, ...attributes } = span.attributes;
    if (span.spanId === "1".repeat(16)) attributes["app.thread"] = "thread-1";
    if (span.spanId === "4".repeat(16)) attributes["app.chat"] = "chat-1";
    return { ...span, attributes };
  });
  const sessionKeys = ["app.chat", "app.thread"];
  await ingest(db, ANALYZED, new Set(), { spans, sessionKeys });
  await ingest(db, SKIPPED, new Set([TRACE]), { spans, sessionKeys });

  await reanalyzeStoredTraces(SKIPPED, [TRACE], reanalysisDeps(db, { builds: 0 }));

  const analyzed = await ledgerRows(db, ANALYZED);
  assert.ok(analyzed.some((row) => row.sessionId === "thread-1"));
  assert.deepEqual(await ledgerRows(db, SKIPPED), analyzed);
  await build(db, { projectId: ANALYZED });
  await build(db, { projectId: SKIPPED });
  assert.deepEqual(await turnsOf(db, SKIPPED), await turnsOf(db, ANALYZED));
});

test("an MCP transport session stays an MCP session, as at ingest", async () => {
  const db = await setup();
  // No conversation id: the run's session comes from `mcp.session.id`, which model calls ignore.
  const spans = exportSpans().map((span) => {
    const { "gen_ai.conversation.id": _session, ...attributes } = span.attributes;
    if (span.spanId === "1".repeat(16)) attributes["mcp.session.id"] = "mcp-1";
    return { ...span, attributes };
  });
  await ingest(db, ANALYZED, new Set(), { spans });
  await ingest(db, SKIPPED, new Set([TRACE]), { spans });

  await reanalyzeStoredTraces(SKIPPED, [TRACE], reanalysisDeps(db, { builds: 0 }));

  const analyzed = await ledgerRows(db, ANALYZED);
  assert.ok(analyzed.some((row) => row.sessionId === "mcp-1"));
  assert.deepEqual(await ledgerRows(db, SKIPPED), analyzed);
});

test("many trace ids are read in parts", async () => {
  const db = await setup();
  await ingest(db, ANALYZED);
  await ingest(db, SKIPPED, new Set([TRACE]));
  const ids = [
    ...Array.from({ length: 70_000 }, (_, i) => i.toString(16).padStart(32, "0")),
    TRACE,
  ];

  const result = await reanalyzeStoredTraces(SKIPPED, ids, reanalysisDeps(db, { builds: 0 }));

  assert.equal(result.traces, 1);
  assert.deepEqual(await ledgerRows(db, SKIPPED), await ledgerRows(db, ANALYZED));
});

test("reanalyzed rows are received now, after the turn build's cursor", async () => {
  const db = await setup();
  await ingest(db, SKIPPED, new Set([TRACE]));
  const before = new Date();

  await reanalyzeStoredTraces(SKIPPED, [TRACE], reanalysisDeps(db, { builds: 0 }));

  const rows = (await storedEvents(db, SKIPPED)).filter((row) => row.traceId === TRACE);
  assert.ok(rows.length > 0);
  for (const row of rows) assert.ok(row.receivedAt >= new Date(before.getTime() - 1_000));
});

test("a second reanalysis writes no row and queues no build", async () => {
  const db = await setup();
  await ingest(db, SKIPPED, new Set([TRACE]));
  await reanalyzeStoredTraces(SKIPPED, [TRACE], reanalysisDeps(db, { builds: 0 }));
  const first = await ledgerRows(db, SKIPPED);

  const recorder = { builds: 0 };
  const again = await reanalyzeStoredTraces(SKIPPED, [TRACE], reanalysisDeps(db, recorder));

  assert.equal(again.rows, 0);
  assert.equal(recorder.builds, 0);
  assert.deepEqual(await ledgerRows(db, SKIPPED), first);
});

test("a trace of another project, or one not stored, is not reanalyzed", async () => {
  const db = await setup();
  await ingest(db, ANALYZED, new Set([TRACE]));

  const recorder = { builds: 0 };
  const result = await reanalyzeStoredTraces(
    SKIPPED,
    [TRACE, "c".repeat(32)],
    reanalysisDeps(db, recorder),
  );

  assert.deepEqual(result, { traces: 0, spans: 0, rows: 0 });
  assert.equal(recorder.builds, 0);
  assert.equal((await ledgerRows(db, SKIPPED)).length, 0);
});
