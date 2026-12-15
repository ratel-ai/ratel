import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  findTracesWithModelCalls,
  insertEventsWithMetrics,
  insertOtelSpans,
} from "@/lib/ingest/otlp/queries";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import { chTestRows, clearTraceTables } from "@/lib/platform/clickhouse/test-rows";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { ApiKey } from "@/lib/platform/projects/schema";
import { MAX_PROMPT_CHARS } from "./prompt-text";
import { handleTracesRequest, type TracesHandlerDeps } from "./route-handler";

/**
 * The ledger rows of an export whose text Postgres could refuse: an ask cut at its limit in the
 * middle of a character, and a NUL or half of a surrogate pair that the client sent. The export is
 * POSTed to the traces route against a migrated database. Each row of the export is stored, and a
 * cut text ends on a whole character.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const TRACE_ID = "e".repeat(32);
const ROOT = "1".repeat(16);
const CHAT = "2".repeat(16);
const START_NS = "1764064800000000000";
const END_NS = "1764064801000000000";
const BEFORE_LIMIT = "x".repeat(MAX_PROMPT_CHARS - 1);

const KEY: ApiKey = {
  id: "key-1",
  projectId: PROJECT_ID,
  name: "test",
  keyHash: "hash",
  keyPrefix: "rtl_abc",
  createdAt: new Date(),
  lastUsedAt: new Date(),
  revokedAt: null,
  expiresAt: null,
  scopes: ["*"],
  rateLimitPerMinute: null,
};

type Db = ReturnType<typeof getDb>;

interface StoredRow {
  type: string;
  span_id: string;
  prompt: string | null;
  agent: string | null;
  error_message: string | null;
}

test("an ask cut at its limit in the middle of an emoji is stored before the emoji, with every row of its export", async () => {
  const rows = await ingest({ ask: `${BEFORE_LIMIT}😀 and more` });
  assert.deepEqual(
    rows.map((row) => row.type),
    ["agent_run", "otlp_model_call"],
  );
  assert.equal(rows[0]?.prompt, BEFORE_LIMIT);
});

test("an ask cut in a combining sequence or a joined emoji ends before the whole character", async () => {
  // "e" and a combining acute accent: one character of two code units.
  const accent = await ingest({ ask: `${BEFORE_LIMIT}e\u0301 café` });
  assert.equal(accent[0]?.prompt, BEFORE_LIMIT);
  // A family emoji: three emoji joined by two zero-width joiners. The limit falls after a joiner.
  const family = "👨\u200d👩\u200d👧";
  const before = "x".repeat(MAX_PROMPT_CHARS - 3);
  const joined = await ingest({ ask: `${before}${family} at home` });
  assert.equal(joined[0]?.prompt, before);
  // A text within the limit stays whole.
  const whole = await ingest({ ask: `short ask ${family}` });
  assert.equal(whole[0]?.prompt, `short ask ${family}`);
});

test("a NUL or half of a surrogate pair that the client sent does not lose the rows of its export", async () => {
  const rows = await ingest({
    ask: "find my tasks\u0000 now",
    agent: "helper\ud83d",
    errorType: "timeout\u0000",
  });
  assert.deepEqual(
    rows.map((row) => row.type),
    ["agent_run", "otlp_model_call"],
  );
  assert.deepEqual(
    [rows[0]?.prompt, rows[0]?.agent, rows[0]?.error_message],
    ["find my tasks now", "helper\ufffd", "timeout"],
  );
});

interface ExportText {
  ask: string;
  agent?: string;
  errorType?: string;
}

/** POSTs one run (an `invoke_agent` root and its `chat` call) and returns its ledger rows. */
async function ingest(text: ExportText): Promise<StoredRow[]> {
  const { client, db } = await setup();
  try {
    const res = await handleTracesRequest(
      new Request("http://localhost/api/v1/traces", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer rtl_k" },
        body: exportJson(text),
      }),
      routeDeps(db),
    );
    assert.equal(res.status, 202);
    return await chTestRows<StoredRow>(
      `SELECT type, span_id, ${PROMPT} AS prompt, ${AGENT} AS agent, error_message
         FROM trace_events FINAL WHERE ingest_source = 'otlp' ORDER BY type, span_id`,
    );
  } finally {
    await client.close();
  }
}

/** `payload ->> 'key'` on the ClickHouse payload (JSON text). */
const payloadText = (key: string) =>
  `if(JSONHas(payload, '${key}') AND JSONType(payload, '${key}') != 'Null', JSONExtractString(payload, '${key}'), NULL)`;
const PROMPT = payloadText("prompt");
const AGENT = payloadText("agent");

async function setup(): Promise<{ client: PGlite; db: Db }> {
  // The trace events are stored in ClickHouse: every run starts with empty tables.
  await clearTraceTables();
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug)
    values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug)
    values ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent');
  `);
  return { client, db: drizzle(client, { schema }) as unknown as Db };
}

function routeDeps(db: Db): TracesHandlerDeps {
  const deps: TracesHandlerDeps = {
    scope: "ingest:traces",
    isDbConfigured: () => true,
    hashApiKey: (s) => `hashed:${s}`,
    findActiveApiKeyByHash: async () => KEY,
    touchApiKey: async () => {},
    insertEventsWithMetrics: (projectId, rows) => insertEventsWithMetrics(projectId, rows, db),
    insertTraceEvents: (projectId, events) => insertTraceEvents(projectId, events, db),
    insertOtelSpans: (projectId, rows) => insertOtelSpans(projectId, rows, db),
    shouldSampleRejection: () => true,
    // A refused insert is logged, not thrown: fail the test on it.
    logError: (message, err) => assert.fail(`${message}: ${String(err)}`),
    logWarn: () => {},
    traceTurns: {
      enqueueBuild: async () => null,
      scheduleProjectDrain: () => {},
    },
    agentSpanDedupe: {
      findTracesWithModelCalls: (projectId, traceIds) =>
        findTracesWithModelCalls(projectId, traceIds, db),
    },
  };
  return deps;
}

function exportJson({ ask, agent = "helper", errorType }: ExportText): string {
  const messages = JSON.stringify([{ role: "user", parts: [{ type: "text", content: ask }] }]);
  const attr = (key: string, value: string) => ({ key, value: { stringValue: value } });
  const spans = [
    {
      traceId: TRACE_ID,
      spanId: ROOT,
      name: "invoke_agent helper",
      kind: 1,
      startTimeUnixNano: START_NS,
      endTimeUnixNano: END_NS,
      attributes: [
        attr("gen_ai.operation.name", "invoke_agent"),
        attr("gen_ai.agent.name", agent),
        attr("gen_ai.conversation.id", "conv-1"),
        attr("gen_ai.input.messages", messages),
        ...(errorType ? [attr("error.type", errorType)] : []),
      ],
    },
    {
      traceId: TRACE_ID,
      spanId: CHAT,
      parentSpanId: ROOT,
      name: "chat claude-sonnet-5",
      kind: 3,
      startTimeUnixNano: START_NS,
      endTimeUnixNano: END_NS,
      attributes: [
        attr("gen_ai.operation.name", "chat"),
        attr("gen_ai.request.model", "claude-sonnet-5"),
        attr("gen_ai.input.messages", messages),
      ],
    },
  ];
  return JSON.stringify({
    resourceSpans: [
      {
        resource: { attributes: [attr("service.name", "fixture-agent")] },
        scopeSpans: [{ scope: { name: "fixture" }, spans }],
      },
    ],
  });
}
