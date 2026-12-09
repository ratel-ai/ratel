import assert from "node:assert/strict";
import { test } from "node:test";
import { loadStoredPropertyNames, setTracePropertyState } from "@/lib/ingest/properties/store";
import {
  CHILD,
  ingestPropertyExport,
  propertyExport,
  ROOT,
  testPropertyIngest,
} from "@/lib/ingest/properties/test-support";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";
import { backfillTraceProperties } from "@/lib/synthesis/traces/property-backfill";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import { createPgRqlExecutor } from "../adapters/pg-executor";
import { compileRql, type RqlCompileOptions } from "../compile";
import { createRqlGate, runRql } from "../run";
import { pglitePoolOf } from "./test-support";

/**
 * RTL-1775 end to end: an export goes in through the traces route, its span keeps the key of the
 * project's own (`app.plan`), RQL reads it with no index, refuses a filter on it until it is
 * indexed, and reads the indexed property after the fill.
 */

const TRACE = "5b8efff798038103d269b633813fc60c";
// The spans of `propertyExport` start at 1794000000 s.
const NOW = new Date(1_794_000_000_000 + 3_600_000);

test("a custom attribute is read with no index; a filter on it needs the index", async () => {
  const { client, db } = await setupDb();
  await ingestPropertyExport(db, propertyExport(TRACE), {
    properties: testPropertyIngest(db).capture,
  });
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  const pool = pglitePoolOf(client);
  const deps = {
    executor: createPgRqlExecutor(pool),
    gate: createRqlGate(),
    observe: async () => {},
    organizationOf: async () => undefined,
  };
  const compile = async (text: string, options: Partial<RqlCompileOptions> = {}) =>
    compileRql(text, {
      now: NOW,
      properties: await loadStoredPropertyNames(PROJECT_ID, db),
      ...options,
    });
  const run = async (text: string) => {
    const compiled = await compile(text);
    if (!compiled.ok) assert.fail(`${compiled.error.code}: ${compiled.error.message}`);
    const result = await runRql(compiled, { projectId: PROJECT_ID }, deps);
    if (!result.ok) assert.fail(`${result.error.code}: ${result.error.message}`);
    return result.rows;
  };

  const { rows: stored } = await client.query<{ span_id: string; attributes: object }>(
    `select span_id, attributes from otel_spans order by span_id`,
  );
  assert.deepEqual(
    stored.map((row) => [row.span_id, (row.attributes as Record<string, unknown>)["app.plan"]]),
    [
      [ROOT, "pro"],
      [CHILD, "free"],
    ],
  );

  assert.deepEqual(
    await run("select span_id, attributes['app.plan'] as plan from events order by span_id"),
    [
      [ROOT, "pro"],
      [CHILD, "free"],
    ],
  );

  const refused = await compile("select count(*) from events where attributes['app.plan'] = 'pro'");
  assert.ok(!refused.ok);
  assert.equal(refused.error.code, "property_not_indexed");
  assert.match(refused.error.fix, /Trace properties/);

  await setTracePropertyState(PROJECT_ID, "app.plan", "indexed", db);
  // The raw store is gone: the fill reads the spans' own attributes.
  await client.exec(`delete from otlp_raw_exports`);
  await backfillTraceProperties(db, { projectId: PROJECT_ID, apply: true });
  assert.deepEqual(
    await run(
      "select properties['app.plan'] as plan, count(*) as traces from traces where properties['app.plan'] = 'pro' group by plan",
    ),
    [["pro", 1]],
  );
  await pool.end();
});
