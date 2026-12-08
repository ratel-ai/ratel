import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_GEO_ATTRIBUTES } from "@/lib/ingest/geo/attributes";
import { saveGeoAttributes } from "@/lib/ingest/geo/store";
import { listTraceProperties, recordPropertyKeys } from "@/lib/ingest/properties/store";
import {
  ingestPropertyExport,
  propertyExport,
  testPropertyIngest,
} from "@/lib/ingest/properties/test-support";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";
import { createPgRqlExecutor } from "@/lib/synthesis/rql/adapters/pg-executor";
import { compileRql } from "@/lib/synthesis/rql/compile";
import { createRqlGate, runRql } from "@/lib/synthesis/rql/run";
import { pglitePoolOf } from "@/lib/synthesis/rql/tests/test-support";
import { listAttributeKeys } from "./attribute-keys";
import {
  backfillSpanAttributes,
  spanAttributeBackfillOptionsFromArgs,
} from "./span-attribute-backfill";

/**
 * RTL-1775 for spans stored before ingest kept the sender's own keys: an export shaped like a
 * customer's agent root (custom string, number and boolean keys, a locale and a user id) is read
 * with `attributes['key']` once ingest stores it today.
 */

const TRACE = "2f131929ea05fadfc05999420733677e";
const ROOT = "7597819b5ba69f2e";
// 1794000000 s, as the property exports.
const START_NS = "1794000000000000000";
const NOW = new Date(1_794_000_000_000 + 3_600_000);
const WINDOW = { since: new Date(1_793_990_000_000), until: NOW };

type Attr = { key: string; value: Record<string, unknown> };
const str = (key: string, value: string): Attr => ({ key, value: { stringValue: value } });
const int = (key: string, value: number): Attr => ({ key, value: { intValue: String(value) } });
const bool = (key: string, value: boolean): Attr => ({ key, value: { boolValue: value } });

function customExport() {
  return {
    resourceSpans: [
      {
        resource: { attributes: [str("service.name", "search-app")] },
        scopeSpans: [
          {
            scope: { name: "search-app" },
            spans: [
              {
                traceId: TRACE,
                spanId: ROOT,
                name: "invoke_agent search",
                kind: 1,
                startTimeUnixNano: START_NS,
                endTimeUnixNano: "1794000000900000000",
                attributes: [
                  str("gen_ai.operation.name", "invoke_agent"),
                  str("gen_ai.agent.name", "search"),
                  str("tenderscan.market", "it"),
                  str("eira.locale", "it-IT"),
                  str("user.id", "user-test-1"),
                  int("tenderscan.results.count", 12),
                  bool("tenderscan.cache.hit", true),
                  str("tenderscan.where_lat", "45.46"),
                ],
                status: {},
              },
            ],
          },
        ],
      },
    ],
  };
}

async function rqlOf(client: Awaited<ReturnType<typeof setupDb>>["client"]) {
  const pool = pglitePoolOf(client);
  const deps = {
    executor: createPgRqlExecutor(pool),
    gate: createRqlGate(),
    observe: async () => {},
    organizationOf: async () => undefined,
  };
  const run = async (text: string) => {
    const compiled = await compileRql(text, { now: NOW, properties: { indexed: [] } });
    if (!compiled.ok) assert.fail(`${compiled.error.code}: ${compiled.error.message}`);
    const result = await runRql(compiled, { projectId: PROJECT_ID }, deps);
    if (!result.ok) assert.fail(`${result.error.code}: ${result.error.message}`);
    return result.rows;
  };
  return { run, end: () => pool.end() };
}

const SELECT_CUSTOM =
  "select attributes['tenderscan.market'] as market, attributes['eira.locale'] as locale, attributes['user.id'] as end_user, attributes['tenderscan.results.count'] as results, attributes['tenderscan.cache.hit'] as hit from events";

test("ingest today keeps the sender's own keys: RQL reads them and the attribute keys list them", async () => {
  const { client, db } = await setupDb();
  await ingestPropertyExport(db, customExport(), {
    properties: testPropertyIngest(db).capture,
  });
  const rql = await rqlOf(client);

  assert.deepEqual(await rql.run(SELECT_CUSTOM), [["it", "it-IT", "user-test-1", "12", "true"]]);
  const keys = (await listAttributeKeys(PROJECT_ID, WINDOW, db)).keys.map((key) => key.key);
  for (const key of ["tenderscan.market", "eira.locale", "user.id", "tenderscan.cache.hit"])
    assert.ok(keys.includes(key), `${key} is listed`);
  await rql.end();
});

/** What ingest stored before RTL-1775: the gen_ai keys and the location codes, no key of the sender's. */
const OLD_ATTRIBUTES = {
  "gen_ai.operation.name": "invoke_agent",
  "gen_ai.agent.name": "search",
  "ratel.geo.country": "IT",
};

async function storedAttributes(client: Awaited<ReturnType<typeof setupDb>>["client"]) {
  const { rows } = await client.query<{ attributes: Record<string, unknown>; received_at: Date }>(
    "select attributes, received_at from otel_spans",
  );
  return rows;
}

test("the fill gives spans stored before RTL-1775 the sender's keys from the raw store", async () => {
  const { client, db } = await setupDb();
  // The project reads its latitude from a key of its own: a span never stores it.
  await saveGeoAttributes(
    PROJECT_ID,
    { ...DEFAULT_GEO_ATTRIBUTES, latitude: "tenderscan.where_lat" },
    db,
  );
  await ingestPropertyExport(db, customExport());
  await client.query("update otel_spans set attributes = $1::jsonb", [
    JSON.stringify(OLD_ATTRIBUTES),
  ]);
  const before = await storedAttributes(client);
  const rql = await rqlOf(client);
  assert.deepEqual(await rql.run(SELECT_CUSTOM), [[null, null, null, null, null]]);

  const dry = await backfillSpanAttributes(db, { projectId: PROJECT_ID });
  assert.equal(dry.exports, 1);
  assert.equal(dry.spans, 1);
  assert.deepEqual(await storedAttributes(client), before, "a dry run writes nothing");

  const applied = await backfillSpanAttributes(db, { projectId: PROJECT_ID, apply: true });
  assert.equal(applied.spans, 1);
  assert.deepEqual(await rql.run(SELECT_CUSTOM), [["it", "it-IT", "user-test-1", "12", "true"]]);
  const [after] = await storedAttributes(client);
  assert.equal(after.attributes["ratel.geo.country"], "IT", "a stored key stays");
  assert.equal(after.attributes["tenderscan.where_lat"], undefined, "a location key is not stored");
  assert.deepEqual(
    after.received_at,
    before[0].received_at,
    "the summary sweep does not run again",
  );
  const keys = (await listAttributeKeys(PROJECT_ID, WINDOW, db)).keys.map((key) => key.key);
  assert.ok(keys.includes("tenderscan.market"));

  const again = await backfillSpanAttributes(db, { projectId: PROJECT_ID, apply: true });
  assert.equal(again.spans, 0, "a second run writes nothing");
  await rql.end();
});

/** Each property of the project as the settings section and `list_trace_properties` show it. */
async function propertiesOf(db: Awaited<ReturnType<typeof setupDb>>["db"]) {
  return (await listTraceProperties(PROJECT_ID, db)).map(({ name, state, source }) => ({
    name,
    state,
    source,
  }));
}

test("the fill records the property keys live ingest records, and a second run writes nothing", async () => {
  // Live ingest today: the keys it records for the export.
  const live = await setupDb();
  await ingestPropertyExport(live.db, customExport(), {
    properties: testPropertyIngest(live.db).capture,
  });
  const expected = await propertiesOf(live.db);
  assert.ok(
    expected.some((p) => p.name === "tenderscan.market" && p.state === "detected"),
    "live ingest detects the key",
  );

  // The same export stored before RTL-1775, with no key recorded.
  const { client, db } = await setupDb();
  await ingestPropertyExport(db, customExport());
  await client.query("update otel_spans set attributes = $1::jsonb", [
    JSON.stringify(OLD_ATTRIBUTES),
  ]);
  assert.deepEqual(await propertiesOf(db), []);

  const dry = await backfillSpanAttributes(db, { projectId: PROJECT_ID });
  assert.equal(dry.propertyKeys, expected.length, "a dry run counts the keys");
  assert.deepEqual(await propertiesOf(db), [], "a dry run records no key");

  const applied = await backfillSpanAttributes(db, { projectId: PROJECT_ID, apply: true });
  assert.equal(applied.propertyKeys, expected.length);
  assert.deepEqual(await propertiesOf(db), expected, "the keys and states of live ingest");

  const rows = async () =>
    (await client.query("select * from trace_property_keys order by name")).rows;
  const before = await rows();
  const again = await backfillSpanAttributes(db, { projectId: PROJECT_ID, apply: true });
  assert.equal(again.propertyKeys, 0);
  assert.deepEqual(await rows(), before, "a second run writes nothing");
});

test("the fill records the keys of spans that hold their attributes already", async () => {
  const { db } = await setupDb();
  // Stored by ingest today, but no key was recorded.
  await ingestPropertyExport(db, customExport());
  const applied = await backfillSpanAttributes(db, { projectId: PROJECT_ID, apply: true });
  assert.equal(applied.spans, 0, "no span to fill");
  assert.ok(
    (await propertiesOf(db)).some(
      (p) => p.name === "tenderscan.market" && p.state === "detected" && p.source === "user",
    ),
  );
});

test("the fill never counts a known key again, and queues the fill of a standard property as ingest", async () => {
  const { client, db } = await setupDb();
  await ingestPropertyExport(db, propertyExport(TRACE));
  await recordPropertyKeys(PROJECT_ID, [{ name: "app.plan", source: "user", count: 5 }], db);
  const applied = await backfillSpanAttributes(db, { projectId: PROJECT_ID, apply: true });
  const properties = await listTraceProperties(PROJECT_ID, db);
  assert.equal(properties.find((p) => p.name === "app.plan")?.seenCount, 5, "a known key stays");
  assert.equal(properties.find((p) => p.name === "organization")?.state, "indexed");
  assert.equal(applied.propertyKeys, properties.length - 1);
  const jobs = async () =>
    (
      await client.query<{ payload: { names: string[] } }>(
        "select payload from jobs where kind = 'fill_trace_properties'",
      )
    ).rows.map((row) => [...row.payload.names].sort());
  assert.deepEqual(await jobs(), [["organization", "release"]]);
  await backfillSpanAttributes(db, { projectId: PROJECT_ID, apply: true });
  assert.equal((await jobs()).length, 1, "a second run queues no fill");
});

test("the fill never replaces a value a span stores, and keeps the size bound", async () => {
  const { client, db } = await setupDb();
  await ingestPropertyExport(db, customExport());
  // A stored value of the key wins, and a span 3 bytes under the 16 KiB bound takes no more keys.
  const base = { ...OLD_ATTRIBUTES, "tenderscan.market": "fr", "app.note": "" };
  const pad = 16 * 1024 - 3 - Buffer.byteLength(JSON.stringify(base));
  const near = { ...base, "app.note": "x".repeat(pad) };
  await client.query("update otel_spans set attributes = $1::jsonb, attrs_truncated = false", [
    JSON.stringify(near),
  ]);

  const applied = await backfillSpanAttributes(db, { projectId: PROJECT_ID, apply: true });
  assert.equal(applied.spans, 1);
  const read = async () =>
    (
      await client.query<{ attributes: Record<string, unknown>; attrs_truncated: boolean }>(
        "select attributes, attrs_truncated from otel_spans",
      )
    ).rows[0];
  const row = await read();
  assert.deepEqual(row.attributes, near, "no key fits: the span stays as it is");
  assert.equal(row.attrs_truncated, true, "the dropped keys mark the span truncated");
  const again = await backfillSpanAttributes(db, { projectId: PROJECT_ID, apply: true });
  assert.equal(again.spans, 0);
});

test("the script's arguments: a dry run unless --apply, a project and a page size", () => {
  assert.deepEqual(spanAttributeBackfillOptionsFromArgs(["--project", PROJECT_ID]), {
    projectId: PROJECT_ID,
    apply: false,
    pageSize: 50,
  });
  assert.deepEqual(
    spanAttributeBackfillOptionsFromArgs([
      "--project",
      PROJECT_ID,
      "--apply",
      "--since",
      "2026-11-01",
      "--page-size",
      "10",
    ]),
    { projectId: PROJECT_ID, apply: true, pageSize: 10, since: new Date("2026-11-01") },
  );
  assert.throws(() => spanAttributeBackfillOptionsFromArgs([]), /--project/);
  assert.throws(
    () => spanAttributeBackfillOptionsFromArgs(["--project", PROJECT_ID, "--apply", "--dry-run"]),
    /cannot go together/,
  );
});
