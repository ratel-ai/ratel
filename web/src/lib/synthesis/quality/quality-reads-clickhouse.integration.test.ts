import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import { OTHER_PROJECT, PROJECT, traceDatabase } from "@/lib/synthesis/metrics/trace-fixture";
import {
  countComparisonsPerWindow,
  listQualityCalibrations,
  listQualityProjects,
  loadEvaluableSelections,
  loadServedOnlySelections,
  type QualityQueriesDb,
} from "@/lib/synthesis/quality/queries";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { experimentTraceIds, tracesWithSpans } from "@/lib/views/quality/queries";

/**
 * The quality meter's reads and the trace links of Quality v2 give the same rows from ClickHouse
 * as from Postgres (ADR-0025). The experiment records are seeded in Postgres and reach ClickHouse
 * through the backfill; each read runs on both stores. Without `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
const EXPERIMENT = "mcp_search_operations";
const OTHER_EXPERIMENT = "rerank_probe";
const NOW = Date.now();
const WINDOW = { since: new Date(NOW - 7 * 86_400_000), until: new Date(NOW + 86_400_000) };

let database: Awaited<ReturnType<typeof traceDatabase>>;
let db: QualityQueriesDb;
let ch: RqlTestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  database = await traceDatabase();
  db = database.db as unknown as QualityQueriesDb;
  await database.seed([
    { id: "trace-a", startedAt: hoursAgo(30), spans: [{ tool: "search" }] },
    { id: "trace-b", startedAt: hoursAgo(20) },
  ]);
  await seedLogs();
  ch = await createRqlTestClickHouse();
  await backfillToClickHouse(ch, database.db, [PROJECT, OTHER_PROJECT], NOW);
  restore = await setClickHouseForWrites(ch.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  await database.client.close();
});

test("the shadow-tested searches read the same from both stores", { skip }, async () => {
  for (const limit of [5000, 3, 1]) {
    const read = () => loadEvaluableSelections(PROJECT, EXPERIMENT, WINDOW, db, limit);
    const pg = await withTelemetryReads("postgres", read);
    const fromCh = await withTelemetryReads("clickhouse", read);
    assert.ok(pg.selections.length > 0);
    assert.deepEqual(fromCh, pg, `limit ${limit}`);
  }
  const full = await withTelemetryReads("clickhouse", () =>
    loadEvaluableSelections(PROJECT, EXPERIMENT, WINDOW, db),
  );
  // The fixture reaches every branch the read has.
  assert.equal(full.diagnostics.invokedToolKey, "ratel.experiment.invocation.tool_id");
  assert.ok(full.selections.some((s) => s.invokedRank?.rank === null));
  assert.ok(full.selections.some((s) => s.arms.some((arm) => arm.resultScores !== null)));
});

test("the calibrations, the window counts and the projects read the same", { skip }, async () => {
  await same(() => listQualityCalibrations(PROJECT, WINDOW, db));
  await same(() => listQualityProjects(WINDOW, db));
  const counts = await same(() => countComparisonsPerWindow(PROJECT, EXPERIMENT, [1, 2, 7], db));
  assert.ok(counts.earliest instanceof Date);
});

test("the served-only searches read the same from both stores", { skip }, async () => {
  for (const limit of [5000, 1]) {
    const served = await same(() =>
      loadServedOnlySelections(PROJECT, EXPERIMENT, WINDOW, db, limit),
    );
    assert.ok(served.length > 0);
  }
});

test("the trace links of Quality v2 read the same from both stores", { skip }, async () => {
  const sightings = [
    { selectionId: "sel-1", occurredAt: new Date(hoursAgo(30)) },
    { selectionId: "sel-2", occurredAt: new Date(hoursAgo(20)) },
    { selectionId: "sel-3", occurredAt: new Date(hoursAgo(10)) },
    { selectionId: "sel-1", occurredAt: new Date(hoursAgo(1)) },
  ];
  const traces = await same(() =>
    experimentTraceIds(PROJECT, EXPERIMENT, sightings, WINDOW, viewDb()),
  );
  assert.deepEqual([...traces.keys()].sort(), ["sel-1", "sel-2"]);
  const kept = await same(() =>
    tracesWithSpans(PROJECT, ["trace-a", "trace-b", "trace-none"], viewDb()),
  );
  assert.deepEqual([...kept].sort(), ["trace-a", "trace-b"]);
});

test("the reads go to ClickHouse when it is on, and to Postgres without a URL", {
  skip,
}, async () => {
  // A comparison only ClickHouse has: a read of Postgres cannot count it.
  await ch.telemetry.client.insert({
    table: "logs",
    values: [
      {
        project_id: PROJECT,
        occurred_at: chTime(hoursAgo(2)),
        trace_id: "",
        id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        event_name: "ratel.experiment.comparison",
        severity_number: 9,
        experiment_name: "only_in_clickhouse",
        experiment_selection_id: "sel-ch",
        experiment_attrs: "{}",
        attributes: {},
        attrs_truncated: false,
        received_at: chTime(hoursAgo(2)),
        version: 1,
      },
    ],
    format: "JSONEachRow",
  });
  const names = async () =>
    (await listQualityCalibrations(PROJECT, WINDOW, db)).map((row) => row.experimentName);
  assert.ok((await withTelemetryReads("clickhouse", names)).includes("only_in_clickhouse"));
  assert.ok(!(await withTelemetryReads("postgres", names)).includes("only_in_clickhouse"));
  const back = await setClickHouseForWrites(ch.telemetry.settings, null);
  try {
    assert.ok(!(await withTelemetryReads("clickhouse", names)).includes("only_in_clickhouse"));
  } finally {
    await back();
  }
});

async function same<T>(read: () => Promise<T>): Promise<T> {
  const pg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", read);
  assert.deepEqual(fromCh, pg);
  return pg;
}

function hoursAgo(hours: number): string {
  return new Date(NOW - hours * 3_600_000).toISOString();
}

function chTime(iso: string): string {
  return iso.replace("T", " ").replace("Z", "");
}

let logId = 0;

/**
 * The records a shadow-tested partner emits, with the cases each read has to keep apart: a
 * comparison per search (two at one instant, one without a selection, one of another experiment,
 * one of another project, one outside the window), the `results` per arm (a retried copy, an arm
 * of spaces), `invocation` records (attributed or not, a rank, the tool in the raw attributes)
 * and `selection` records with and without a comparison.
 */
async function seedLogs(): Promise<void> {
  const rows: string[] = [];
  const log = (row: {
    project?: string;
    event: string;
    at: string;
    experiment?: string | null;
    arm?: string | null;
    selection?: string | null;
    trace?: string | null;
    attrs?: Record<string, unknown>;
    attributes?: Record<string, unknown>;
  }) => {
    logId += 1;
    const text = (value: string | null | undefined) =>
      value == null ? "null" : `'${value.replace(/'/g, "''")}'`;
    const json = (value: unknown) => `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`;
    rows.push(`(
      'bbbbbbbb-bbbb-4bbb-8bbb-${logId.toString(16).padStart(12, "0")}',
      '${row.project ?? PROJECT}', '${row.at}', '${row.event}', 9,
      ${text(row.experiment === undefined ? EXPERIMENT : row.experiment)}, ${text(row.arm)},
      ${text(row.selection)}, ${text(row.trace)}, ${json(row.attrs ?? {})},
      ${json(row.attributes ?? {})})`);
  };
  const comparison = (selection: string | null, at: string, attrs: Record<string, unknown>) =>
    log({
      event: "ratel.experiment.comparison",
      at,
      arm: "ratel",
      selection,
      attrs: {
        "ratel.experiment.query": " unlink tasks ",
        "ratel.experiment.served.arm": "legacy",
        "ratel.experiment.shadow.arm": "ratel",
        "ratel.experiment.served.outcome": "ok",
        "ratel.experiment.shadow.outcome": "",
        "ratel.experiment.served.duration_ms": 1500.5,
        "ratel.experiment.shadow.duration_ms": 44,
        "ratel.experiment.agreement.k": 5,
        ...attrs,
      },
    });
  const results = (selection: string, arm: string, ids: unknown, scores?: unknown) =>
    log({
      event: "ratel.experiment.results",
      at: hoursAgo(0.5),
      arm,
      selection,
      attrs: {
        "ratel.experiment.result_ids": ids,
        ...(scores === undefined ? {} : { "ratel.experiment.result_scores": scores }),
      },
    });

  comparison("sel-1", hoursAgo(30), {});
  log({
    event: "ratel.experiment.comparison",
    at: hoursAgo(30),
    selection: "sel-1",
    trace: "trace-a",
    attrs: { "ratel.experiment.query": 42 },
  });
  comparison("sel-2", hoursAgo(20), {
    "ratel.experiment.shadow.arm": "  ",
    "ratel.experiment.query": "",
  });
  log({
    event: "ratel.experiment.comparison",
    at: hoursAgo(20),
    selection: "sel-2",
    trace: "trace-b",
  });
  comparison("sel-3", hoursAgo(10), {
    "ratel.experiment.served.arm": 7,
    "ratel.experiment.agreement.k": "5",
  });
  comparison("sel-4", hoursAgo(10), { "ratel.experiment.served.duration_ms": null });
  comparison(null, hoursAgo(9), {});
  comparison("sel-old", hoursAgo(24 * 9), {});
  log({
    event: "ratel.experiment.comparison",
    at: hoursAgo(8),
    selection: "sel-x",
    experiment: OTHER_EXPERIMENT,
  });
  log({
    event: "ratel.experiment.comparison",
    at: hoursAgo(8),
    selection: "sel-y",
    experiment: null,
  });
  log({
    project: OTHER_PROJECT,
    event: "ratel.experiment.comparison",
    at: hoursAgo(8),
    selection: "sel-o",
  });

  results("sel-1", "ratel", ["a", "b", 3], [0.9, "x", 0.4]);
  results("sel-1", "legacy", ["b"]);
  results("sel-1", "ratel", ["retried"]);
  results("sel-2", " legacy ", "not a list", []);
  results("sel-3", "   ", ["ignored"]);
  results("sel-served-1", "ratel", ["c", "d"], [1, 2]);

  log({
    event: "ratel.experiment.invocation",
    at: hoursAgo(0.5),
    arm: "legacy",
    selection: "sel-1",
    attrs: {
      "ratel.experiment.invocation.attributed": true,
      "ratel.experiment.invocation.tool_id": " b ",
    },
  });
  log({
    event: "ratel.experiment.invocation",
    at: hoursAgo(0.4),
    selection: "sel-1",
    attrs: {
      "ratel.experiment.invocation.attributed": true,
      "ratel.experiment.invocation.rank": -1,
      "ratel.experiment.effective_arm": "legacy",
    },
  });
  log({
    event: "ratel.experiment.invocation",
    at: hoursAgo(0.5),
    arm: " ratel ",
    selection: "sel-2",
    attrs: {
      "ratel.experiment.invocation.attributed": false,
      "ratel.experiment.invocation.tool_id": "nope",
    },
  });
  log({
    event: "ratel.experiment.invocation",
    at: hoursAgo(0.4),
    arm: " ratel ",
    selection: "sel-2",
    attrs: { "ratel.experiment.invocation.rank": 2 },
    attributes: { "gen_ai.tool.name": "lookup" },
  });
  log({
    event: "ratel.experiment.invocation",
    at: hoursAgo(0.4),
    arm: "ratel",
    selection: "sel-served-1",
    attrs: { "ratel.experiment.invocation.attributed": "yes", "ratel.tool.id": "c" },
  });

  log({ event: "ratel.experiment.selection", at: hoursAgo(30), arm: "legacy", selection: "sel-1" });
  log({
    event: "ratel.experiment.selection",
    at: hoursAgo(6),
    arm: "legacy",
    selection: "sel-served-1",
    attrs: { "ratel.experiment.effective_arm": " ratel ", "ratel.experiment.query": "find docs" },
  });
  log({
    event: "ratel.experiment.selection",
    at: hoursAgo(5),
    arm: "legacy",
    selection: "sel-served-1",
  });
  log({
    event: "ratel.experiment.selection",
    at: hoursAgo(4),
    arm: "  ",
    selection: "sel-served-2",
  });
  log({
    event: "ratel.experiment.selection",
    at: hoursAgo(3),
    arm: "legacy",
    selection: "sel-served-3",
  });

  await database.client.exec(`insert into otel_logs
    (id, project_id, occurred_at, event_name, severity_number, experiment_name, experiment_arm,
     experiment_selection_id, trace_id, experiment_attrs, attributes)
    values ${rows.join(",\n")};`);
}

/** The database of the Quality v2 reads. */
function viewDb(): Parameters<typeof tracesWithSpans>[2] {
  return database.db as unknown as Parameters<typeof tracesWithSpans>[2];
}
