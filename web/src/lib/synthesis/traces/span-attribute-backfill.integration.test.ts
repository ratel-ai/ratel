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
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";
import { listAttributeKeys } from "./attribute-keys";
import {
  readSpans,
  testClickHouseClient,
  truncateTraceTables,
  updateClickHouse,
} from "./clickhouse-test-reads";
import {
  backfillSpanAttributes,
  spanAttributeBackfillOptionsFromArgs,
} from "./span-attribute-backfill";

/**
 * RTL-1775 for spans stored before ingest kept the sender's own keys: an export shaped like a
 * customer's agent root (custom string, number and boolean keys, a locale and a user id) is read
 * from the span's `attributes` map in ClickHouse (what RQL's `attributes['key']` reads) once
 * ingest stores it today.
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

/** The custom keys of the project's stored spans, from their `attributes` map; null when absent. */
async function customValues(): Promise<(string | null)[][]> {
  const keys = [
    "tenderscan.market",
    "eira.locale",
    "user.id",
    "tenderscan.results.count",
    "tenderscan.cache.hit",
  ];
  const rows = await chRows<{ values: (string | null)[] }>(
    testClickHouseClient(),
    ch`SELECT arrayMap(k -> if(mapContains(attributes, k), attributes[k], NULL), ${keys}) AS values
      FROM spans FINAL WHERE is_deleted = 0 AND project_id = ${PROJECT_ID}`,
  );
  return rows.map((row) => row.values);
}

/** A database with no trace data of another test: they share the project id. */
async function setup() {
  await truncateTraceTables();
  return setupDb();
}

/** Stores these attributes on every span, as a row written before RTL-1775 holds them. */
async function storeAttributes(attributes: Record<string, string>, truncated?: boolean) {
  const quote = (value: string) => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  const map = Object.entries(attributes)
    .map(([key, value]) => `${quote(key)}, ${quote(value)}`)
    .join(", ");
  await updateClickHouse(
    "spans",
    `attributes = map(${map}), attributes_json = ${quote(JSON.stringify(attributes))}${
      truncated === undefined ? "" : `, attrs_truncated = ${truncated}`
    }`,
    `project_id = '${PROJECT_ID}'`,
  );
}

const SELECT_CUSTOM = [["it", "it-IT", "user-test-1", "12", "true"]];

test("ingest today keeps the sender's own keys: the span's attributes hold them and the attribute keys list them", async () => {
  const { db } = await setup();
  await ingestPropertyExport(db, customExport(), {
    properties: testPropertyIngest(db).capture,
  });

  assert.deepEqual(await customValues(), SELECT_CUSTOM);
  const keys = (await listAttributeKeys(PROJECT_ID, WINDOW, db)).keys.map((key) => key.key);
  for (const key of ["tenderscan.market", "eira.locale", "user.id", "tenderscan.cache.hit"])
    assert.ok(keys.includes(key), `${key} is listed`);
});

/** What ingest stored before RTL-1775: the gen_ai keys and the location codes, no key of the sender's. */
const OLD_ATTRIBUTES = {
  "gen_ai.operation.name": "invoke_agent",
  "gen_ai.agent.name": "search",
  "ratel.geo.country": "IT",
};

async function storedAttributes() {
  return (await readSpans(PROJECT_ID)).map((row) => ({
    attributes: row.attributes as Record<string, unknown>,
    received_at: row.receivedAt,
  }));
}

test("the fill gives spans stored before RTL-1775 the sender's keys from the raw store", async () => {
  const { db } = await setup();
  // The project reads its latitude from a key of its own: a span never stores it.
  await saveGeoAttributes(
    PROJECT_ID,
    { ...DEFAULT_GEO_ATTRIBUTES, latitude: "tenderscan.where_lat" },
    db,
  );
  await ingestPropertyExport(db, customExport());
  await storeAttributes(OLD_ATTRIBUTES);
  const before = await storedAttributes();
  assert.deepEqual(await customValues(), [[null, null, null, null, null]]);

  const dry = await backfillSpanAttributes(db, { projectId: PROJECT_ID });
  assert.equal(dry.exports, 1);
  assert.equal(dry.spans, 1);
  assert.deepEqual(await storedAttributes(), before, "a dry run writes nothing");

  const applied = await backfillSpanAttributes(db, { projectId: PROJECT_ID, apply: true });
  assert.equal(applied.spans, 1);
  assert.deepEqual(await customValues(), SELECT_CUSTOM);
  const [after] = await storedAttributes();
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
});

test("the fill masks a key in the words of an error, as ingest does", async () => {
  const { db } = await setup();
  const key = `sk-ant-${"k".repeat(40)}`;
  const body = customExport();
  body.resourceSpans[0].scopeSpans[0].spans[0].attributes.push(
    str("error.message", `401 ${key} refused`),
  );
  await ingestPropertyExport(db, body);
  await storeAttributes(OLD_ATTRIBUTES);

  await backfillSpanAttributes(db, { projectId: PROJECT_ID, apply: true });

  const [after] = await storedAttributes();
  assert.equal(after.attributes["error.message"], "401 [API_KEY] refused");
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
  const live = await setup();
  await ingestPropertyExport(live.db, customExport(), {
    properties: testPropertyIngest(live.db).capture,
  });
  const expected = await propertiesOf(live.db);
  assert.ok(
    expected.some((p) => p.name === "tenderscan.market" && p.state === "detected"),
    "live ingest detects the key",
  );

  // The same export stored before RTL-1775, with no key recorded.
  const { client, db } = await setup();
  await ingestPropertyExport(db, customExport());
  await storeAttributes(OLD_ATTRIBUTES);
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
  const { db } = await setup();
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
  const { client, db } = await setup();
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
  const { db } = await setup();
  await ingestPropertyExport(db, customExport());
  // A stored value of the key wins, and a span 3 bytes under the 16 KiB bound takes no more keys.
  const base = { ...OLD_ATTRIBUTES, "tenderscan.market": "fr", "app.note": "" };
  const pad = 16 * 1024 - 3 - Buffer.byteLength(JSON.stringify(base));
  const near = { ...base, "app.note": "x".repeat(pad) };
  await storeAttributes(near, false);

  const applied = await backfillSpanAttributes(db, { projectId: PROJECT_ID, apply: true });
  assert.equal(applied.spans, 1);
  const [row] = await readSpans(PROJECT_ID);
  assert.deepEqual(row?.attributes, near, "no key fits: the span stays as it is");
  assert.equal(row?.attrsTruncated, true, "the dropped keys mark the span truncated");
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
