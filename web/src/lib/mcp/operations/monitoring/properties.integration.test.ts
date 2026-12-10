import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { composition } from "@/lib/composition/ports";
import { changeTraceProperty } from "@/lib/ingest/properties/actions";
import {
  listTraceProperties,
  loadIndexedProperties,
  loadStoredPropertyNames,
  recordPropertyKeys,
} from "@/lib/ingest/properties/store";
import { tracePropertyStorage } from "@/lib/synthesis/traces/property-storage";
import { propertyReadOperations, propertyWriteOperations } from "./properties";
import {
  KEY_AUTH,
  type Monitoring,
  monitoring,
  ORG,
  OTHER,
  PROJECT,
  personAuth,
} from "./test-support";

/**
 * The trace property tools over a real database (RTL-395): the same action as the console's
 * server action, behind the same flag and admin check, and one project's keys and values never
 * reach another project, through the tools, the settings loader or the action.
 */

let m: Monitoring;
/** The organization's own limit; undefined, the deployment's. */
const limit: { value: number | undefined } = { value: undefined };
const organization = async () => ({
  id: ORG,
  limitOverrides:
    limit.value === undefined ? null : { maxIndexedPropertiesPerProject: limit.value },
});
before(async () => {
  m = await monitoring((deps) => {
    const propertyDeps = {
      storage: (db: ReturnType<typeof deps.db>) => tracePropertyStorage(db, () => {}),
      organization,
    };
    return [
      ...propertyReadOperations(deps, propertyDeps),
      ...propertyWriteOperations(deps, propertyDeps),
    ];
  });
});
beforeEach(async () => {
  await m.client.exec(
    "delete from trace_property_keys; delete from jobs; delete from otel_trace_summaries",
  );
  await recordPropertyKeys(
    PROJECT,
    [
      { name: "app.plan", source: "user", count: 4 },
      { name: "organization", source: "standard", count: 2 },
      { name: "user", source: "standard", count: 2 },
    ],
    m.db,
  );
  await m.client.exec(`
    insert into otel_trace_summaries (project_id, trace_id, started_at, duration_ms, has_error,
      input_tokens, output_tokens, cost_usd, spans_max_received_at, properties)
    values ('${PROJECT}', 't1', now(), 1, false, 0, 0, 0, now(), '{"organization":"acme"}'),
      ('${OTHER}', 't2', now(), 1, false, 0, 0, 0, now(), '{"organization":"acme"}');
  `);
  limit.value = undefined;
  m.events.length = 0;
});
after(() => m.client.close());

const change = (params: object, auth = personAuth()) =>
  m.call("change_trace_property", { projectId: PROJECT, ...params }, auth);

test("list_trace_properties lists each property with its state and source", async () => {
  const listed = await m.data<{
    summary: string;
    indexing: unknown;
    rows: Array<Record<string, unknown>>;
  }>("list_trace_properties");
  assert.equal(
    listed.summary,
    "3 trace properties, 2 indexed: organization, user. Of the project's own, 0 are indexed and the limit is 20.",
  );
  assert.deepEqual(listed.indexing, { used: 0, limit: 20, notice: null });
  assert.deepEqual(
    listed.rows.map(({ name, state, source, column, valuesStored }) => ({
      name,
      state,
      source,
      column,
      valuesStored,
    })),
    [
      {
        name: "organization",
        state: "indexed",
        source: "standard",
        column: null,
        valuesStored: true,
      },
      {
        name: "user",
        state: "indexed",
        source: "standard",
        column: "end_user_id",
        valuesStored: false,
      },
      { name: "app.plan", state: "detected", source: "user", column: null, valuesStored: false },
    ],
  );
});

test("an admin indexes, stops and erases through MCP; a member and a key cannot", async () => {
  for (const auth of [personAuth("member"), KEY_AUTH]) {
    const refused = await change({ action: "index", name: "app.plan" }, auth);
    assert.equal(!refused.ok && refused.error, "forbidden");
  }
  const indexed = await change({ action: "index", name: "app.plan" });
  assert.ok(indexed.ok, JSON.stringify(indexed));
  assert.deepEqual(
    (indexed.data as { property: { state: string }; filling: boolean }).filling,
    true,
  );
  const jobs = await m.client.query<{ kind: string; payload: unknown }>(
    "select kind, payload from jobs where project_id = $1",
    [PROJECT],
  );
  assert.deepEqual(jobs.rows, [
    { kind: "fill_trace_properties", payload: { names: ["app.plan"] } },
  ]);
  assert.equal(m.events.at(-1)?.event, "project_settings_updated");

  const stopped = await change({ action: "stop", name: "organization", erase: true });
  assert.ok(stopped.ok, JSON.stringify(stopped));
  assert.deepEqual((stopped.data as { erased: object }).erased, { spans: 0, traces: 1 });
  const { rows } = await m.client.query<{ project_id: string; properties: unknown }>(
    "select project_id, properties from otel_trace_summaries order by project_id",
  );
  // The other project keeps its value.
  assert.deepEqual(rows, [
    { project_id: PROJECT, properties: {} },
    { project_id: OTHER, properties: { organization: "acme" } },
  ]);
  const column = await change({ action: "stop", name: "user" });
  assert.equal(!column.ok && column.error, "invalid_params");
  const misplaced = await change({ action: "index", name: "app.plan", erase: true });
  assert.equal(!misplaced.ok && misplaced.error, "invalid_params");
});

interface Listed {
  summary: string;
  indexing: { used: number; limit: number | null; notice: { message: string } | null };
  rows: { name: string; state: string }[];
}
const list = () => m.data<Listed>("list_trace_properties");

/** The project's own keys, detected: `app.k1` to `app.k<count>`. */
const detectOwn = (count: number) =>
  recordPropertyKeys(
    PROJECT,
    Array.from({ length: count }, (_, i) => ({
      name: `app.k${i + 1}`,
      source: "user" as const,
      count: 1,
    })),
    m.db,
  );

test("with a limit of 30, the 30th property is indexed and the 31st is refused with the notice", async () => {
  limit.value = 30;
  await detectOwn(31);
  for (let i = 1; i <= 30; i += 1) {
    const indexed = await change({ action: "index", name: `app.k${i}` });
    assert.ok(indexed.ok, JSON.stringify(indexed));
  }
  const refused = await change({ action: "index", name: "app.k31" });
  assert.ok(!refused.ok);
  assert.equal(refused.error, "quota_exceeded");
  assert.equal(refused.reason, "limit");
  assert.match(
    refused.message,
    /^This project indexes 30 trace properties of its own, and the limit is 30\./,
  );
  // The list says the same before the try.
  const { indexing, summary } = await list();
  assert.deepEqual(
    { ...indexing, notice: indexing.notice?.message },
    { used: 30, limit: 30, notice: refused.message },
  );
  assert.ok(summary.endsWith(refused.message), summary);
  // Every reader has all 30.
  assert.equal((await loadStoredPropertyNames(PROJECT, m.db)).indexed.length, 31);
});

test("a limit lowered below the count keeps the indexed ones, and refuses a new one", async () => {
  await detectOwn(3);
  for (const name of ["app.k1", "app.k2"]) assert.ok((await change({ action: "index", name })).ok);
  limit.value = 1;
  const refused = await change({ action: "index", name: "app.k3" });
  assert.match(
    refused.ok ? "" : refused.message,
    /indexes 2 trace properties of its own, and the limit is 1\. They keep working\. Stop 2 to index another/,
  );
  // Ingest still stores their values, and a query still reads them.
  const indexed = await loadIndexedProperties(PROJECT, m.db);
  assert.ok(indexed.has("app.k1") && indexed.has("app.k2") && !indexed.has("app.k3"));
  const { indexed: readable } = await loadStoredPropertyNames(PROJECT, m.db);
  assert.ok(readable.includes("app.k1") && readable.includes("app.k2"));
  // Indexing one that is indexed already is no new one.
  assert.ok((await change({ action: "index", name: "app.k1" })).ok);
  // At 1 of 1 there is no room yet; at 0 of 1 there is.
  await change({ action: "stop", name: "app.k1" });
  assert.equal((await change({ action: "index", name: "app.k3" })).ok, false);
  await change({ action: "stop", name: "app.k2" });
  assert.ok((await change({ action: "index", name: "app.k3" })).ok);
});

test("with a limit of 0 the index is refused; a standard property is never counted or refused", async () => {
  limit.value = 0;
  const refused = await change({ action: "index", name: "app.plan" });
  assert.equal(!refused.ok && refused.error, "quota_exceeded");
  assert.equal(!refused.ok && refused.reason, "limit");
  assert.match(refused.ok ? "" : refused.message, /is turned off/);
  assert.equal((await list()).indexing.used, 0);
  await change({ action: "stop", name: "organization" });
  assert.ok((await change({ action: "index", name: "organization" })).ok);
});

test("the edition's notice reaches the agent: its words, and its action as the person's step", async (t) => {
  const previous = composition.entitlements;
  t.after(() => {
    composition.entitlements = previous;
  });
  const steps: [string, string | undefined][] = [
    ["https://example.com/more", "https://example.com/more"],
    ["/org/acme/more", "http://localhost:3000/org/acme/more"],
  ];
  limit.value = 0;
  for (const [href, url] of steps) {
    const notice = { message: "No room.", action: { label: "Ask for more", href } };
    composition.entitlements = { ...previous, limitNotice: () => notice };
    const refused = await change({ action: "index", name: "app.plan" });
    assert.ok(!refused.ok);
    assert.deepEqual(
      [refused.message, refused.reason, refused.personStep, refused.consoleUrl],
      ["No room.", "limit", "Ask for more", url],
    );
    assert.deepEqual((await list()).indexing, { used: 0, limit: 0, notice });
  }
});

test("tenant: project A's keys and values do not reach project B", async () => {
  // The tools.
  const listed = await m.call("list_trace_properties", { projectId: OTHER }, personAuth());
  assert.ok(listed.ok);
  assert.deepEqual((listed.data as { rows: unknown[] }).rows, []);
  const indexed = await m.call(
    "change_trace_property",
    { projectId: OTHER, action: "index", name: "app.plan" },
    personAuth(),
  );
  assert.equal(!indexed.ok && indexed.error, "not_found");
  const erased = await m.call(
    "change_trace_property",
    { projectId: OTHER, action: "erase", name: "organization" },
    personAuth(),
  );
  assert.equal(!erased.ok && erased.error, "not_found");
  // A key bound to project A cannot reach B at all.
  const keyed = await m.call("list_trace_properties", { projectId: OTHER });
  assert.equal(!keyed.ok && keyed.error, "forbidden");
  // The settings loader.
  assert.deepEqual(await listTraceProperties(OTHER, m.db), []);
  // The console's action, as its server action calls it, for project B.
  const action = await changeTraceProperty(
    OTHER,
    { action: "index", name: "app.plan" },
    {
      ...tracePropertyStorage(m.db, () => {}),
      findProjectScope: async (id) => ({
        project: { id },
        organization: { id: ORG },
        role: "admin",
      }),
      isRestricted: async () => false,
      observe: async () => {},
    },
  );
  assert.deepEqual(action, {
    ok: false,
    reason: "not_found",
    error: "This project's traces carry no property app.plan.",
  });
  assert.equal((await listTraceProperties(PROJECT, m.db))[2]?.state, "detected");
});
