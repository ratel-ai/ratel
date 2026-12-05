import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { RuntimeEventsDb } from "@/lib/ingest/runtime-events/queries";
import {
  countRuntimeEventsByTypeAndSubject,
  listToolCallStats,
} from "@/lib/ingest/runtime-events/tool-call-stats";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";

// RP-1805: an SDK-only project has no event_metrics rows, so its tool figures come from trace_events.

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const SINCE = new Date("2026-11-01T00:00:00.000Z");
const UNTIL = new Date("2026-11-02T00:00:00.000Z");

let rowNumber = 0;

/** One trace_events row: [project, type, tool, tookMs, at, ingestSource, skill]. */
function row(
  projectId: string,
  type: string,
  toolId: string | null,
  tookMs: number | null,
  at: string,
  ingestSource = "runtime",
  skillId: string | null = null,
): string {
  rowNumber += 1;
  const id = `00000000-0000-8000-8000-${rowNumber.toString().padStart(12, "0")}`;
  const sql = (value: string | number | null) =>
    value === null ? "null" : typeof value === "number" ? String(value) : `'${value}'`;
  return `(${sql(id)}, ${sql(projectId)}, ${sql(type)}, ${sql(at)}, ${sql(at)}, ${sql(ingestSource)}, ${sql(`c-${rowNumber}`)}, ${sql(toolId)}, ${sql(skillId)}, ${sql(tookMs)}, '{}')`;
}

async function setup(): Promise<RuntimeEventsDb> {
  const client = await createMigratedPGlite();
  const rows = [
    // search_docs: 10 calls of 100..1000 ms, 2 of them errors.
    ...Array.from({ length: 8 }, (_, i) =>
      row(PROJECT_ID, "invoke_end", "search_docs", (i + 1) * 100, "2026-11-01T10:00:00Z"),
    ),
    row(PROJECT_ID, "invoke_error", "search_docs", 900, "2026-11-01T11:00:00Z"),
    row(PROJECT_ID, "invoke_error", "search_docs", 1000, "2026-11-01T11:00:00Z"),
    // send_email: 1 call.
    row(PROJECT_ID, "invoke_end", "send_email", 40, "2026-11-01T12:00:00Z"),
    // Not a finished tool call: the start fact and a search.
    row(PROJECT_ID, "invoke_start", "send_email", null, "2026-11-01T12:00:00Z"),
    row(PROJECT_ID, "search", null, 5, "2026-11-01T12:00:00Z"),
    row(PROJECT_ID, "skill_invoke", null, null, "2026-11-01T12:00:00Z", "runtime", "triage"),
    // Outside the window, on the until edge, another project.
    row(PROJECT_ID, "invoke_end", "search_docs", 5_000, "2026-10-31T23:59:59Z"),
    row(PROJECT_ID, "invoke_end", "search_docs", 5_000, "2026-11-02T00:00:00Z"),
    row(OTHER_PROJECT_ID, "invoke_end", "search_docs", 5_000, "2026-11-01T10:00:00Z"),
  ];
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT_ID}', '${ORG_ID}', 'Main', 'main'),
      ('${OTHER_PROJECT_ID}', '${ORG_ID}', 'Other', 'other');
    insert into trace_events
      (id, project_id, type, occurred_at, received_at, ingest_source, client_event_id,
       tool_id, skill_id, took_ms, payload)
    values ${rows.join(",\n")};
  `);
  return drizzle(client, { schema }) as unknown as RuntimeEventsDb;
}

test("listToolCallStats: per-tool calls, errors, p50 and p95 for an SDK-only project", async () => {
  const db = await setup();

  const stats = await listToolCallStats(PROJECT_ID, { since: SINCE, until: UNTIL }, db);

  assert.deepEqual(stats, [
    {
      toolId: "search_docs",
      calls: 10,
      errors: 2,
      p50Ms: 550,
      p95Ms: 955,
      sdkCalls: 10,
      otlpCalls: 0,
    },
    { toolId: "send_email", calls: 1, errors: 0, p50Ms: 40, p95Ms: 40, sdkCalls: 1, otlpCalls: 0 },
  ]);
});

test("listToolCallStats: one tool, and the limit", async () => {
  const db = await setup();

  const one = await listToolCallStats(
    PROJECT_ID,
    { since: SINCE, until: UNTIL, toolId: "send_email" },
    db,
  );
  const capped = await listToolCallStats(PROJECT_ID, { since: SINCE, until: UNTIL, limit: 1 }, db);

  assert.deepEqual(
    one.map((stat) => stat.toolId),
    ["send_email"],
  );
  assert.deepEqual(
    capped.map((stat) => stat.toolId),
    ["search_docs"],
  );
});

test("countRuntimeEventsByTypeAndSubject: counts per type and subject over the exact window", async () => {
  const db = await setup();

  const counts = await countRuntimeEventsByTypeAndSubject(
    PROJECT_ID,
    { since: SINCE, until: UNTIL },
    db,
  );

  assert.deepEqual(counts, [
    { type: "invoke_end", subject: "search_docs", count: 8 },
    { type: "invoke_error", subject: "search_docs", count: 2 },
    { type: "invoke_end", subject: "send_email", count: 1 },
    { type: "invoke_start", subject: "send_email", count: 1 },
    { type: "search", subject: null, count: 1 },
    { type: "skill_invoke", subject: "triage", count: 1 },
  ]);
});

test("countRuntimeEventsByTypeAndSubject: the type filter", async () => {
  const db = await setup();

  const counts = await countRuntimeEventsByTypeAndSubject(
    PROJECT_ID,
    { since: SINCE, until: UNTIL, type: "invoke_error" },
    db,
  );

  assert.deepEqual(counts, [{ type: "invoke_error", subject: "search_docs", count: 2 }]);
});
