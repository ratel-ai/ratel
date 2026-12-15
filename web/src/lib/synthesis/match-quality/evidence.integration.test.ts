import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { BuildableTraceEvent } from "@/lib/ingest/trace-events/clickhouse-write";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { loadInvokedToolsBySearchId, observeRetrieval } from "./evidence";

// The trace events live in ClickHouse (the test preload gives this process its own database);
// each test seeds its own project, so the tests share nothing.
const AT = new Date("2026-09-10T12:00:00Z");
const WINDOW = {
  since: new Date("2026-09-03T12:00:00Z"),
  until: new Date("2026-09-10T13:00:00Z"),
};

let PROJECT = randomUUID();
let OTHER = randomUUID();

function seeded() {
  PROJECT = randomUUID();
  OTHER = randomUUID();
}

let eventSeq = 0;
function traceEvent(over: Partial<BuildableTraceEvent> = {}): BuildableTraceEvent {
  eventSeq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(eventSeq).padStart(12, "0")}`,
    projectId: PROJECT,
    type: "invoke_end",
    occurredAt: AT,
    clientEventId: `c-${eventSeq}`,
    payload: {},
    ...over,
  };
}

test("an invoked tool is joined to its search through search_id", async () => {
  seeded();

  await seedTraceEvents([
    traceEvent({ searchId: "sel-1", toolId: "refund_payment" }),
    traceEvent({ searchId: "sel-2", toolId: "list_invoices", type: "invoke_start" }),
  ]);

  const found = await loadInvokedToolsBySearchId(PROJECT, ["sel-1", "sel-2"], WINDOW);
  assert.equal(found.get("sel-1"), "refund_payment");
  assert.equal(found.get("sel-2"), "list_invoices");
});

test("the earliest invocation wins, so a later step is not mistaken for the answer", async () => {
  seeded();

  await seedTraceEvents([
    traceEvent({
      searchId: "sel-1",
      toolId: "second_step",
      occurredAt: new Date(AT.getTime() + 30_000),
    }),
    traceEvent({ searchId: "sel-1", toolId: "first_step", occurredAt: AT }),
  ]);

  const found = await loadInvokedToolsBySearchId(PROJECT, ["sel-1"], WINDOW);
  assert.equal(found.get("sel-1"), "first_step");
});

test("an invocation just past the window edge is still joined to its search", async () => {
  seeded();

  // A search at the very end of the window is followed by its invoke seconds
  // later, which lands outside it. Bounding the read by the window would drop
  // exactly the most recent evidence.
  await seedTraceEvents([
    traceEvent({
      searchId: "sel-1",
      toolId: "refund_payment",
      occurredAt: new Date(WINDOW.until.getTime() + 60_000),
    }),
  ]);

  const found = await loadInvokedToolsBySearchId(PROJECT, ["sel-1"], WINDOW);
  assert.equal(found.get("sel-1"), "refund_payment");
});

test("an invocation an hour past the window is a different session, not a follow-through", async () => {
  seeded();

  await seedTraceEvents([
    traceEvent({
      searchId: "sel-1",
      toolId: "refund_payment",
      occurredAt: new Date(WINDOW.until.getTime() + 2 * 60 * 60 * 1000),
    }),
  ]);

  const found = await loadInvokedToolsBySearchId(PROJECT, ["sel-1"], WINDOW);
  assert.equal(found.size, 0);
});

test("non-invoke events and another project's rows never leak in", async () => {
  seeded();

  await seedTraceEvents([
    traceEvent({ searchId: "sel-1", toolId: "searched", type: "search" }),
    traceEvent({ searchId: "sel-1", toolId: "not_ours", projectId: OTHER }),
    traceEvent({ searchId: "sel-2", toolId: null }),
  ]);

  const found = await loadInvokedToolsBySearchId(PROJECT, ["sel-1", "sel-2"], WINDOW);
  assert.equal(found.size, 0);
});

test("an empty search-id list does not query at all", async () => {
  seeded();
  assert.equal((await loadInvokedToolsBySearchId(PROJECT, [], WINDOW)).size, 0);
});

test("retrieval stages are read from the preserved search payload", async () => {
  seeded();

  await seedTraceEvents([
    traceEvent({ type: "search", topK: 5, payload: { stages: ["bm25", "dense", "rrf"] } }),
    traceEvent({ type: "search", topK: 5, payload: { stages: ["bm25", "dense", "rrf"] } }),
    // The newest search, with another configuration: the most common one still wins.
    traceEvent({
      type: "search",
      topK: 5,
      occurredAt: new Date(AT.getTime() + 60_000),
      payload: { stages: ["bm25"] },
    }),
    // Not a search, so it contributes nothing.
    traceEvent({ type: "invoke_end", payload: { stages: ["nonsense"] } }),
  ]);

  const observed = await observeRetrieval(PROJECT, WINDOW);
  assert.deepEqual(observed.stages, ["bm25", "dense", "rrf"]);
  assert.equal(observed.topK, 5);
  assert.equal(observed.samples, 3);
});

test("a project whose SDK reports no stages gets an absence, not a default", async () => {
  seeded();

  await seedTraceEvents([
    traceEvent({ type: "search", topK: 8, payload: { took_ms: 3 } }),
    traceEvent({ type: "search", payload: null as never }),
  ]);

  const observed = await observeRetrieval(PROJECT, WINDOW);
  assert.deepEqual(observed.stages, []);
  assert.equal(observed.samples, 0);
  assert.equal(observed.topK, 8);
});
