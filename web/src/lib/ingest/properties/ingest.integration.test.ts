import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  chTestRows,
  clearTraceTables,
  settleSpans,
} from "@/lib/platform/clickhouse/test-rows";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import { listTraceProperties, setTracePropertyState } from "./store";
import {
  CHILD,
  ingestPropertyExport,
  propertyExport,
  ROOT,
  testPropertyIngest,
} from "./test-support";

/**
 * Ingest and the summary sweep against a real schema: what a project's export leaves in
 * `trace_property_keys`, and the `properties` of the stored spans and trace summaries (ClickHouse).
 */

const TRACE = "5b8efff798038103d269b633813fc60c";
const LATER = "6c9f0008a9149214e37ac744924fd71d";

/** The property values of the trace's stored spans (in ClickHouse), by span. */
async function spanValues(_client: PGlite, traceId: string) {
  const rows = await chTestRows<{ span_id: string; properties: Record<string, string> }>(
    `SELECT span_id, properties FROM spans FINAL WHERE trace_id = '${traceId}' ORDER BY span_id`,
  );
  return Object.fromEntries(rows.map((row) => [row.span_id, row.properties]));
}

/** The trace's summary (in ClickHouse). */
async function summary(_client: PGlite, traceId: string) {
  const [row] = await chTestRows<{ properties: Record<string, string>; end_user_id: string }>(
    `SELECT properties, end_user_id FROM traces FINAL WHERE trace_id = '${traceId}'`,
  );
  return row;
}

/** A fresh database, and empty trace tables in ClickHouse. */
async function setup() {
  await clearTraceTables();
  return setupDb();
}

/** The summary sweep, over spans old enough for it to read from ClickHouse. */
async function refreshSummaries(db: Parameters<typeof refreshTraceSummaries>[1]) {
  await settleSpans();
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
}

test("ingest records every key, indexes the standard ones at first sight and stores only their values", async () => {
  const { client, db } = await setup();
  // No plan is read: the open-source edition and a free Cloud plan get the same.
  await ingestPropertyExport(db, propertyExport(TRACE), {
    properties: testPropertyIngest(db).capture,
  });
  await refreshSummaries(db);

  const listed = await listTraceProperties(PROJECT_ID, db);
  assert.deepEqual(
    listed.map(({ name, state, source, column }) => [name, state, source, column]).sort(),
    [
      ["app.plan", "detected", "user", null],
      ["organization", "indexed", "standard", null],
      ["release", "indexed", "standard", null],
      ["service", "indexed", "standard", "service_name"],
      ["user", "indexed", "standard", "end_user_id"],
    ],
  );
  // Each span its own value, then its ancestors', then its resource's. The user, a summary
  // column already, and app.plan, only detected, are stored nowhere here.
  assert.deepEqual(await spanValues(client, TRACE), {
    [ROOT]: { organization: "acme", release: "1.2.3" },
    [CHILD]: { organization: "other", release: "1.2.3" },
  });
  // The root wins on the trace.
  assert.deepEqual(await summary(client, TRACE), {
    properties: { organization: "acme", release: "1.2.3" },
    end_user_id: "user-7",
  });
  await client.close();
});

test("a key the user indexes gets its values from the next export on", async () => {
  const { client, db } = await setup();
  const ingest = testPropertyIngest(db);
  await ingestPropertyExport(db, propertyExport(TRACE), { properties: ingest.capture });
  await setTracePropertyState(PROJECT_ID, "app.plan", "indexed", db);
  await ingestPropertyExport(db, propertyExport(LATER, "team"), { properties: ingest.capture });
  await refreshSummaries(db);
  assert.deepEqual((await summary(client, TRACE))?.properties, {
    organization: "acme",
    release: "1.2.3",
  });
  assert.deepEqual((await summary(client, LATER))?.properties, {
    organization: "acme",
    release: "1.2.3",
    "app.plan": "team",
  });
  await client.close();
});

test("ingest records only the keys that are a property name, and only a span's own keys", async () => {
  const { client, db } = await setup();
  const body = propertyExport(TRACE);
  const attributes = body.resourceSpans[0].scopeSpans[0].spans[0].attributes as unknown[];
  const text = (key: string) => ({ key, value: { stringValue: "x" } });
  attributes.push(
    text("app.region-1"),
    text("the plan of this account is"),
    text("<b>plan</b>"),
    text("app.‮gnp.exe"),
    text("app.plan\n"),
    text("constructor"),
    { key: "__proto__", value: { kvlistValue: { values: [text("app.hidden")] } } },
  );
  await ingestPropertyExport(db, body, { properties: testPropertyIngest(db).capture });

  const listed = await listTraceProperties(PROJECT_ID, db);
  assert.deepEqual(
    listed.filter(({ source }) => source === "user").map(({ name }) => name),
    ["app.plan", "app.region-1"],
  );
  await client.close();
});
