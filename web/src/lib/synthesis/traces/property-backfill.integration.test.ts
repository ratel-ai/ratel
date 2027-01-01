import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { setTracePropertyState } from "@/lib/ingest/properties/store";
import {
  CHILD,
  ingestPropertyExport,
  propertyExport,
  ROOT,
  testPropertyIngest,
} from "@/lib/ingest/properties/test-support";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";
import {
  readSpans,
  readTraceSummaries,
  receiveSpansAt,
  truncateTraceTables,
  updateClickHouse,
} from "./clickhouse-test-reads";
import { backfillTraceProperties, propertyBackfillOptionsFromArgs } from "./property-backfill";
import { erasePropertyValues } from "./property-values";
import { refreshTraceSummaries } from "./summary-refresh";

/**
 * The fill of stored traces from the raw store, and the erase, against a real schema: a key of
 * the user's own that ingest only detected becomes indexed, and the traces stored before get its
 * values, as ingest would have stored them.
 */

const TRACE = "5b8efff798038103d269b633813fc60c";
const OTHER_PROJECT = "33333333-3333-4333-8333-333333333333";
const OTHER_TRACE = "7d0a1119b0250325f48bd855a52ee82e";

/** The stored spans and summaries, from ClickHouse. */
async function snapshot(_client?: PGlite) {
  const spans = (await readSpans()).map((row) => ({
    project_id: row.projectId,
    span_id: row.spanId,
    properties: row.properties,
    received_at: row.receivedAt,
  }));
  const summaries = (await readTraceSummaries()).map((row) => ({
    project_id: row.projectId,
    trace_id: row.traceId,
    properties: row.properties,
    updated_at: row.updatedAt,
  }));
  return { spans, summaries };
}

/** The properties of each stored span of a trace, by span id. */
async function spanProperties(traceId: string) {
  return Object.fromEntries(
    (await readSpans())
      .filter((row) => row.traceId === traceId)
      .map((row) => [row.spanId, row.properties]),
  );
}

async function setup() {
  // Every test ingests the same traces, and the sweep walks every project's spans.
  await truncateTraceTables();
  const { client, db } = await setupDb();
  await client.exec(`
    insert into projects (id, organization_id, name, slug)
    values ('${OTHER_PROJECT}', '22222222-2222-4222-8222-222222222222', 'Other', 'other');
  `);
  const ingest = testPropertyIngest(db);
  await ingestPropertyExport(db, propertyExport(TRACE), { properties: ingest.capture });
  await ingestPropertyExport(db, propertyExport(OTHER_TRACE), {
    projectId: OTHER_PROJECT,
    properties: ingest.capture,
  });
  // The sweep reads a span once it is a minute old.
  await receiveSpansAt(new Date(Date.now() - 120_000));
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  return { client, db };
}

test("the fill gives old traces the values of a newly indexed key, and a second run changes nothing", async () => {
  const { client, db } = await setup();
  await setTracePropertyState(PROJECT_ID, "app.plan", "indexed", db);
  const before = await snapshot(client);

  const dryRun = await backfillTraceProperties(db, { projectId: PROJECT_ID, pageSize: 1 });
  assert.deepEqual(dryRun, {
    exports: 1,
    undecodable: 0,
    storedTraces: 0,
    spans: 2,
    summaries: 1,
    batches: 1,
  });
  assert.deepEqual(await snapshot(client), before, "a dry run writes nothing");

  const first = await backfillTraceProperties(db, { projectId: PROJECT_ID, apply: true });
  assert.deepEqual(first, {
    exports: 1,
    undecodable: 0,
    storedTraces: 0,
    spans: 2,
    summaries: 1,
    batches: 1,
  });
  assert.deepEqual(await spanProperties(TRACE), {
    [ROOT]: { organization: "acme", release: "1.2.3", "app.plan": "pro" },
    [CHILD]: { organization: "other", release: "1.2.3", "app.plan": "free" },
  });
  const after = await snapshot(client);
  // The root wins on the trace; received_at and updated_at are kept, so no sweep runs again.
  assert.deepEqual(
    after.summaries.map((row) => (row as { properties: unknown }).properties),
    [
      { organization: "acme", release: "1.2.3", "app.plan": "pro" },
      { organization: "acme", release: "1.2.3" },
    ],
  );
  assert.deepEqual(
    after.spans.map((row) => (row as { received_at: unknown }).received_at),
    before.spans.map((row) => (row as { received_at: unknown }).received_at),
  );
  assert.deepEqual(
    after.summaries.map((row) => (row as { updated_at: unknown }).updated_at),
    before.summaries.map((row) => (row as { updated_at: unknown }).updated_at),
  );

  const second = await backfillTraceProperties(db, { projectId: PROJECT_ID, apply: true });
  assert.deepEqual(second, {
    exports: 1,
    undecodable: 0,
    storedTraces: 0,
    spans: 0,
    summaries: 0,
    batches: 1,
  });
  assert.deepEqual(await snapshot(client), after);
  // The sweep agrees with the fill.
  await receiveSpansAt(new Date(Date.now() - 61_000));
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  const [summary] = (await readTraceSummaries(PROJECT_ID)).filter((row) => row.traceId === TRACE);
  assert.deepEqual(summary?.properties, {
    organization: "acme",
    release: "1.2.3",
    "app.plan": "pro",
  });
  await client.close();
});

test("spans older than the raw store fill from their stored attributes (RTL-1775)", async () => {
  const { client, db } = await setup();
  // The raw store pruned the export: only the spans' own attributes hold the key now.
  await client.exec(`delete from otlp_raw_exports`);
  await setTracePropertyState(PROJECT_ID, "app.plan", "indexed", db);
  const before = await snapshot(client);

  const dryRun = await backfillTraceProperties(db, { projectId: PROJECT_ID, pageSize: 1 });
  assert.deepEqual(dryRun, {
    exports: 0,
    undecodable: 0,
    storedTraces: 1,
    spans: 2,
    summaries: 1,
    batches: 1,
  });
  assert.deepEqual(await snapshot(client), before, "a dry run writes nothing");

  const first = await backfillTraceProperties(db, { projectId: PROJECT_ID, apply: true });
  assert.equal(first.spans, 2);
  assert.equal(first.summaries, 1);
  assert.deepEqual(await spanProperties(TRACE), {
    [ROOT]: { organization: "acme", release: "1.2.3", "app.plan": "pro" },
    [CHILD]: { organization: "other", release: "1.2.3", "app.plan": "free" },
  });
  const summaries = (await readTraceSummaries(PROJECT_ID)).filter((row) => row.traceId === TRACE);
  assert.deepEqual(summaries[0]?.properties, {
    organization: "acme",
    release: "1.2.3",
    "app.plan": "pro",
  });
  // The other project's trace is never read.
  const other = await readTraceSummaries(OTHER_PROJECT);
  assert.deepEqual(other[0]?.properties, { organization: "acme", release: "1.2.3" });

  const second = await backfillTraceProperties(db, { projectId: PROJECT_ID, apply: true });
  assert.equal(second.spans, 0);
  assert.equal(second.summaries, 0);
  await client.close();
});

test("the fill masks a key in the words of an error, from the raw store and from stored spans", async () => {
  const key = `sk-ant-${"k".repeat(40)}`;
  const text = `401 ${key} refused`;
  for (const source of ["raw export", "stored span"]) {
    await truncateTraceTables();
    const { client, db } = await setupDb();
    const body = propertyExport(TRACE);
    body.resourceSpans[0].scopeSpans[0].spans[0].attributes.push({
      key: "error_class",
      value: { stringValue: text },
    });
    await ingestPropertyExport(db, body, { properties: testPropertyIngest(db).capture });
    if (source === "stored span") {
      await client.exec(`delete from otlp_raw_exports`);
      await updateClickHouse(
        "spans",
        `attributes = map('error_class', '${text}'), attributes_json = '${JSON.stringify({ error_class: text })}'`,
        `span_id = '${ROOT}'`,
      );
    }
    await receiveSpansAt(new Date(Date.now() - 120_000));
    await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
    await setTracePropertyState(PROJECT_ID, "error_class", "indexed", db);

    await backfillTraceProperties(db, { projectId: PROJECT_ID, apply: true });

    const properties = (await spanProperties(TRACE))[ROOT] as Record<string, string>;
    assert.equal(properties.error_class, "401 [API_KEY] refused", source);
    const [summary] = await readTraceSummaries(PROJECT_ID);
    const ofTrace = summary?.properties as Record<string, string>;
    assert.equal(ofTrace.error_class, "401 [API_KEY] refused", source);
    await client.close();
  }
});

test("with no indexed key of its own, the fill has nothing to do", async () => {
  const { client, db } = await setup();
  // The standard ones are stored already: nothing changes.
  const result = await backfillTraceProperties(db, { projectId: PROJECT_ID, apply: true });
  assert.deepEqual(result, {
    exports: 1,
    undecodable: 0,
    storedTraces: 0,
    spans: 0,
    summaries: 0,
    batches: 1,
  });
  const nothing = await backfillTraceProperties(db, {
    projectId: PROJECT_ID,
    names: [],
    apply: true,
  });
  assert.deepEqual(nothing, {
    exports: 0,
    undecodable: 0,
    storedTraces: 0,
    spans: 0,
    summaries: 0,
    batches: 0,
  });
  await client.close();
});

test("a queued fill of a property stopped since writes nothing: an erase stays erased", async () => {
  const { client, db } = await setup();
  // A person indexes the key (the fill is queued), then stops it and erases its values before
  // the drain runs the job.
  await setTracePropertyState(PROJECT_ID, "app.plan", "indexed", db);
  await setTracePropertyState(PROJECT_ID, "app.plan", "detected", db);
  await erasePropertyValues(db, PROJECT_ID, "app.plan");
  const before = await snapshot(client);

  const result = await backfillTraceProperties(db, {
    projectId: PROJECT_ID,
    names: ["app.plan"],
    apply: true,
  });
  assert.deepEqual(result, {
    exports: 0,
    undecodable: 0,
    storedTraces: 0,
    spans: 0,
    summaries: 0,
    batches: 0,
  });
  assert.deepEqual(await snapshot(client), before);
  await client.close();
});

test("the erase removes one property's values from one project only", async () => {
  const { client, db } = await setup();
  const erased = await erasePropertyValues(db, PROJECT_ID, "organization", 1);
  assert.deepEqual(erased, { spans: 2, traces: 1 });
  const rows = (await readTraceSummaries()).map((row) => ({
    project_id: row.projectId,
    properties: row.properties,
  }));
  assert.deepEqual(rows, [
    { project_id: PROJECT_ID, properties: { release: "1.2.3" } },
    { project_id: OTHER_PROJECT, properties: { organization: "acme", release: "1.2.3" } },
  ]);
  const spans = (await readSpans(PROJECT_ID)).map((row) => ({ properties: row.properties }));
  assert.deepEqual(spans, [
    { properties: { release: "1.2.3" } },
    { properties: { release: "1.2.3" } },
  ]);
  assert.deepEqual(await erasePropertyValues(db, PROJECT_ID, "organization"), {
    spans: 0,
    traces: 0,
  });
  await client.close();
});

test("the script's arguments", () => {
  assert.deepEqual(propertyBackfillOptionsFromArgs(["--project", "p"]), {
    projectId: "p",
    apply: false,
    pageSize: 50,
  });
  assert.deepEqual(
    propertyBackfillOptionsFromArgs([
      "--project",
      "p",
      "--apply",
      "--name",
      "a",
      "--name",
      "b",
      "--page-size",
      "5",
    ]),
    { projectId: "p", apply: true, pageSize: 5, names: ["a", "b"] },
  );
  assert.throws(() => propertyBackfillOptionsFromArgs([]), /--project/);
  assert.throws(
    () => propertyBackfillOptionsFromArgs(["--project", "p", "--apply", "--dry-run"]),
    /together/,
  );
});
