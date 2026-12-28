import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { feedbackAttributes } from "@/lib/ingest/agent-feedback/capture";
import { indexSpans } from "@/lib/ingest/otlp/attr-resolve";
import { deriveSpanDimensions } from "@/lib/ingest/otlp/dimensions";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import { toOtelSpanRows } from "@/lib/ingest/otlp/span-rows";
import type { DecodedSpan } from "@/lib/ingest/otlp/types";
import { CLICKHOUSE_SKIP } from "@/lib/platform/clickhouse/test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { type CatalogDb, loadAgentFeedback } from "./load";

/** The feedback of a project from spans that ingest's own row builder and writer stored. */

const ORGANIZATION = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const T0 = Date.parse("2026-12-20T10:00:00.000Z");
const HOUR = 3_600_000;
const WINDOW = { since: new Date(T0), until: new Date(T0 + 24 * HOUR) };
const skip = CLICKHOUSE_SKIP;

type Db = NonNullable<Parameters<typeof insertOtelSpans>[2]> & CatalogDb;
let client: PGlite;
let db: Db;
let next = 0;

const hex = (n: number, length: number) => n.toString(16).padStart(length, "0");

/** One stored tool span; `trace` numbers its trace. */
function span(
  trace: number,
  atMs: number,
  attributes: Record<string, unknown>,
  extra: Partial<DecodedSpan> = {},
): DecodedSpan {
  next += 1;
  return {
    traceId: hex(trace, 32),
    spanId: hex(next, 16),
    parentSpanId: null,
    name: "tool",
    kind: 1,
    startUnixMs: T0 + atMs,
    endUnixMs: T0 + atMs + 100,
    attributes,
    events: [],
    links: [],
    statusCode: 0,
    resourceAttributes: {},
    scopeName: null,
    ...extra,
  } as unknown as DecodedSpan;
}

const call = (tool: string, args: unknown) => ({
  "gen_ai.operation.name": "execute_tool",
  "gen_ai.tool.name": tool,
  "gen_ai.conversation.id": "session-1",
  "gen_ai.tool.call.arguments": typeof args === "string" ? args : JSON.stringify(args),
});

async function store(
  projectId: string,
  spans: DecodedSpan[],
  onConflict: "ignore" | "update" = "ignore",
) {
  const rows = toOtelSpanRows(projectId, spans, undefined, {
    dimensions: deriveSpanDimensions(spans, indexSpans(spans)),
    feedback: feedbackAttributes(spans),
  });
  await insertOtelSpans(projectId, rows, db, { onConflict });
}

before(async () => {
  if (skip) return;
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORGANIZATION}', 'Agent', 'agent'),
      ('${OTHER}', '${ORGANIZATION}', 'Other', 'other');
    insert into runtime_catalog_entries
      (project_id, kind, entry_id, name, description, searchable_description,
       searchable_description_overridden, content_hash) values
      ('${PROJECT}', 'tool', 'docs__search', 'docs__search', 'd', 'd', false, 'h'),
      ('${PROJECT}', 'skill', 'docs__open', 'docs__open', 'd', 'd', false, 'h'),
      ('${OTHER}', 'tool', 'docs__list', 'docs__list', 'd', 'd', false, 'h');
  `);
  db = drizzle(client, { schema }) as unknown as Db;
  const direct = span(
    1,
    1 * HOUR,
    call("give_feedback", { tool_name: "docs__search", message: "direct" }),
  );
  const sent = span(
    4,
    4 * HOUR,
    call("mcp__docs__give_feedback", { tool_name: "open", message: "pair" }),
  );
  await store(PROJECT, [
    direct,
    span(
      2,
      2 * HOUR,
      call("mcp__docs__give_feedback", { tool_name: "search", message: "namespaced" }),
    ),
    span(
      3,
      3 * HOUR,
      call("invoke_tool", { toolId: "docs__give_feedback", args: { message: "gateway" } }),
    ),
    sent,
    span(
      4,
      4 * HOUR + 10,
      {
        "mcp.method.name": "tools/call",
        "gen_ai.tool.call.arguments": JSON.stringify({ tool_name: "open", message: "pair" }),
      },
      {
        name: "tools/call give_feedback",
        kind: 2,
        parentSpanId: sent.spanId,
        resourceAttributes: { "service.name": "docs-server" },
      },
    ),
    span(5, 5 * HOUR, {
      "openinference.span.kind": "TOOL",
      "tool.name": "agentweb_feedback",
      "input.value": JSON.stringify({ message: "other tracer", rating: 2 }),
    }),
    span(
      6,
      6 * HOUR,
      call("mcp__analytics__exec", { command: 'call agent-feedback {"summary":"command"}' }),
    ),
    span(7, 7 * HOUR, call("give_feedback", "{ cut")),
    // A tracer that puts token usage on the tool span: stored as a model call.
    span(
      10,
      8 * HOUR,
      {
        "openinference.span.kind": "TOOL",
        "tool.name": "give_feedback",
        "gen_ai.request.model": "m",
        "gen_ai.usage.input_tokens": 5,
        "input.value": JSON.stringify({ message: "with usage" }),
      },
      { name: "give_feedback" },
    ),
    // None of these is agent feedback.
    span(8, 8 * HOUR, call("submit_feedback", { message: "end user" })),
    span(8, 8 * HOUR, call("mcp__analytics__exec", { command: "info agent-feedback" })),
    span(8, 8 * HOUR, call("search", { query: "give_feedback" })),
    span(9, -1 * HOUR, call("give_feedback", { message: "before the window" })),
  ]);
  // The exporter sends one again.
  await store(PROJECT, [direct]);
  // A row that an importer replaces: only its last content counts.
  const replaced = span(11, 9 * HOUR, call("give_feedback", { message: "old words" }));
  await store(PROJECT, [replaced]);
  replaced.attributes = call("give_feedback", { message: "new words" });
  await store(PROJECT, [replaced], "update");
  await store(OTHER, [
    span(1, 1 * HOUR, call("give_feedback", { tool_name: "list", message: "another project" })),
  ]);
});

after(async () => {
  await client?.close();
});

test("each form of call is one item, with its links and its catalog tool", { skip }, async () => {
  const { items, capped } = await loadAgentFeedback(PROJECT, WINDOW, db);
  assert.equal(capped, false);
  assert.deepEqual(
    items.map(({ message, tool, server, target }) => [message, tool, server, target]),
    [
      ["new words", "give_feedback", null, null],
      ["with usage", "give_feedback", null, null],
      [null, "give_feedback", null, null],
      ["command", "agent-feedback", "analytics", null],
      ["other tracer", "agentweb_feedback", null, null],
      ["pair", "give_feedback", "docs", { name: "open", toolId: null }],
      ["gateway", "give_feedback", "docs", null],
      ["namespaced", "give_feedback", "docs", { name: "docs__search", toolId: "docs__search" }],
      ["direct", "give_feedback", null, { name: "docs__search", toolId: "docs__search" }],
    ],
  );
  assert.equal(items[2]?.captured, false);
  const direct = items.at(-1);
  assert.equal(direct?.traceId, hex(1, 32));
  assert.equal(direct?.sessionId, "session-1");
  assert.equal(direct?.at, new Date(T0 + HOUR).toISOString());
});

test("a project never reads the feedback or the catalog of another", { skip }, async () => {
  const { items } = await loadAgentFeedback(OTHER, WINDOW, db);
  assert.deepEqual(
    items.map(({ message, target }) => [message, target?.toolId]),
    [["another project", "docs__list"]],
  );
});
