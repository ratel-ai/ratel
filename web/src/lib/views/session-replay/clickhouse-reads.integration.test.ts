import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { telemetryReadStore, withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import * as platform from "@/lib/platform/db/tables";
import { PROJECT, traceDatabase } from "@/lib/synthesis/metrics/trace-fixture";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { loadCalibrationMismatches } from "./annotations-load";
import { loadDecisions } from "./decisions-load";
import type { ReplayDb } from "./load";

/**
 * The session replay's reads of telemetry give the same answer from ClickHouse as from Postgres
 * (RTL-2248): the decisions in a session's spans (with their parent tool) and the calibration
 * mismatches of its searches' traces (comparison logs). Spans and logs are seeded in Postgres and
 * reach ClickHouse through the backfill. Without `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
let database: Awaited<ReturnType<typeof traceDatabase>>;
let ch: RqlTestClickHouse;
let restore: () => Promise<void>;
let db: ReplayDb;

const NOW = new Date("2026-11-04T00:00:00Z");

before(async () => {
  if (skip) return;
  database = await traceDatabase();
  db = drizzle(database.client, { schema: platform }) as unknown as ReplayDb;
  await seed();
  ch = await createRqlTestClickHouse();
  await backfillToClickHouse(ch, database.db, [PROJECT], NOW.getTime());
  restore = await setClickHouseForWrites(ch.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  await database.client.close();
});

test("the decisions of a session's traces", { skip }, async () => {
  const found = await same("loadDecisions", () => loadDecisions(PROJECT, ["d1", "d2", "none"], db));
  assert.equal(found.length, 3);
  await same("loadDecisions one trace", () => loadDecisions(PROJECT, ["d2"], db));
  await same("loadDecisions none", () => loadDecisions(PROJECT, [], db));
});

test("the calibration mismatches of a session's searches", { skip }, async () => {
  const at = (iso: string) => new Date(iso).getTime();
  const searches = [
    { kind: "search", index: 1, traceEventId: "e1", at: at("2026-11-02T09:00:00Z") },
    { kind: "search", index: 4, traceEventId: "e2", at: at("2026-11-02T09:00:40Z") },
    { kind: "search", index: 7, traceEventId: "e3", at: at("2026-11-02T10:00:00Z") },
  ] as unknown as Parameters<typeof loadCalibrationMismatches>[1];
  const events = new Map([
    ["e1", { traceId: "d1", occurredAt: null, key: null }],
    ["e2", { traceId: "d1", occurredAt: null, key: null }],
    ["e3", { traceId: "d2", occurredAt: null, key: null }],
  ]);
  const mismatches = await same("loadCalibrationMismatches", () =>
    loadCalibrationMismatches(PROJECT, searches, events, db),
  );
  assert.deepEqual(mismatches.map((row) => [row.step, row.selectionId]).sort(), [
    [1, "sel-1"],
    [4, null],
  ]);
});

async function same<T>(label: string, read: () => Promise<T>): Promise<T> {
  const pg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", () => {
    assert.equal(telemetryReadStore(), "clickhouse");
    return read();
  });
  assert.deepEqual(fromCh, pg, label);
  return pg;
}

/**
 * Two traces with decisions: d1 a decision under a tool call and one at its root (with events),
 * d2 one under a model call. Comparison logs on d1: two disagree on order (one with a selection id,
 * one near the second search), one agrees, one has a text flag, one is too far away; d2's
 * disagrees but is another event.
 */
async function seed(): Promise<void> {
  const decision = (name: string, extra: Record<string, unknown> = {}) => ({
    "ratel.decision.name": name,
    "ratel.decision.input_count": 10,
    "ratel.decision.kept_count": 4,
    ...extra,
  });
  await database.seed([
    {
      id: "d1",
      startedAt: "2026-11-02T09:00:00Z",
      root: {
        attributes: decision("route"),
        events: [{ name: "picked", attributes: { n: 1 } }] as never,
      },
      spans: [
        {
          name: "execute_tool search",
          spanClass: "tool",
          attributes: { "gen_ai.tool.name": "search" },
        },
        { name: "filter", parentSpanId: "d1-0", attributes: decision("filter_tools") },
        { name: "plain", attributes: { other: true } },
      ],
    },
    {
      id: "d2",
      startedAt: "2026-11-02T10:00:00Z",
      spans: [
        { name: "chat", spanClass: "llm_call" },
        { name: "rank", parentSpanId: "d2-0", attributes: decision("rank") },
      ],
    },
  ]);
  const log = (id: number, trace: string, at: string, attrs: string, selection: string | null) =>
    `('a0000000-0000-4000-8000-00000000000${id}', '${PROJECT}', '${at}', 'ratel.experiment.comparison',
      '${trace}', ${selection ? `'${selection}'` : "null"}, '${attrs}', '{}')`;
  await database.client.exec(`
    insert into otel_logs (id, project_id, occurred_at, event_name, trace_id, experiment_selection_id,
        experiment_attrs, attributes) values
      ${log(1, "d1", "2026-11-02T09:00:05Z", '{"ratel.experiment.agreement.exact_order": false}', "sel-1")},
      ${log(2, "d1", "2026-11-02T09:00:45Z", '{"ratel.experiment.agreement.exact_order": false}', null)},
      ${log(3, "d1", "2026-11-02T09:00:10Z", '{"ratel.experiment.agreement.exact_order": true}', "sel-3")},
      ${log(4, "d1", "2026-11-02T09:00:20Z", '{"ratel.experiment.agreement.exact_order": "false"}', "sel-4")},
      ${log(5, "d1", "2026-11-02T09:30:00Z", '{"ratel.experiment.agreement.exact_order": false}', "sel-5")};
    insert into otel_logs (id, project_id, occurred_at, event_name, trace_id, experiment_attrs, attributes)
      values ('a0000000-0000-4000-8000-000000000006', '${PROJECT}', '2026-11-02T10:00:01Z',
        'ratel.experiment.other', 'd2', '{"ratel.experiment.agreement.exact_order": false}', '{}');
  `);
}
