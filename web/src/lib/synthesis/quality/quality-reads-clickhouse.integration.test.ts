import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { NewOtelLog } from "@/lib/ingest/otlp/schema";
import { seedLogs } from "@/lib/platform/clickhouse/seed/test-support";
import { OTHER_PROJECT, PROJECT, traceDatabase } from "@/lib/synthesis/metrics/trace-fixture";
import {
  countComparisonsPerWindow,
  listQualityCalibrations,
  listQualityProjects,
  loadEvaluableSelections,
  loadServedOnlySelections,
  type QualityQueriesDb,
} from "@/lib/synthesis/quality/queries";
import { experimentTraceIds, tracesWithSpans } from "@/lib/views/quality/queries";

/**
 * The quality meter's reads and the trace links of Quality v2, on ClickHouse (ADR-0025). The
 * experiment records and the spans are seeded in ClickHouse (the test preload gives this process
 * its own database); the fixture covers every case each read has to keep apart.
 */

const EXPERIMENT = "mcp_search_operations";
const OTHER_EXPERIMENT = "rerank_probe";
const NOW = Date.now();
const WINDOW = { since: new Date(NOW - 7 * 86_400_000), until: new Date(NOW + 86_400_000) };

/** What the fixture's comparisons count to: see `seedExperimentLogs`. */
const CALIBRATIONS = [
  { experimentName: EXPERIMENT, comparisonCount: 7 },
  { experimentName: OTHER_EXPERIMENT, comparisonCount: 1 },
];
const PROJECTS = [
  [OTHER_PROJECT, 1, 1],
  [PROJECT, 2, 9],
].sort();
const WINDOW_COUNTS = [
  [1, 5],
  [2, 7],
  [7, 7],
];

let database: Awaited<ReturnType<typeof traceDatabase>>;
let db: QualityQueriesDb;

before(async () => {
  database = await traceDatabase();
  db = database.db as unknown as QualityQueriesDb;
  await database.seed([
    { id: "trace-a", startedAt: hoursAgo(30), spans: [{ tool: "search" }] },
    { id: "trace-b", startedAt: hoursAgo(20) },
  ]);
  await seedExperimentLogs();
});

after(async () => {
  await database.client.close();
});

test("the shadow-tested searches, with the cap", async () => {
  const full = await loadEvaluableSelections(PROJECT, EXPERIMENT, WINDOW, db);
  assert.ok(full.selections.length > 0);
  // The fixture reaches every branch the read has.
  assert.equal(full.diagnostics.invokedToolKey, "ratel.experiment.invocation.tool_id");
  assert.ok(full.selections.some((s) => s.invokedRank?.rank === null));
  assert.ok(full.selections.some((s) => s.arms.some((arm) => arm.resultScores !== null)));
  for (const limit of [3, 1]) {
    const capped = await loadEvaluableSelections(PROJECT, EXPERIMENT, WINDOW, db, limit);
    assert.equal(capped.diagnostics.truncated, true, `limit ${limit}`);
    assert.ok(capped.selections.length <= limit);
    assert.equal(capped.diagnostics.comparisonCount, full.diagnostics.comparisonCount);
  }
});

test("the calibrations, the window counts and the projects", async () => {
  assert.deepEqual(await listQualityCalibrations(PROJECT, WINDOW, db), CALIBRATIONS);
  const projects = await listQualityProjects(WINDOW, db);
  assert.deepEqual(
    projects.map((row) => [row.projectId, row.calibrationCount, row.comparisonCount]).sort(),
    PROJECTS,
  );
  const counts = await countComparisonsPerWindow(PROJECT, EXPERIMENT, [1, 2, 7], db);
  assert.deepEqual([...counts.counts.entries()], WINDOW_COUNTS);
  assert.ok(counts.earliest instanceof Date);
});

test("the served-only searches", async () => {
  const served = await loadServedOnlySelections(PROJECT, EXPERIMENT, WINDOW, db);
  assert.ok(served.length > 0);
  assert.ok(served.every((selection) => selection.selectionId.startsWith("sel-served")));
  assert.equal((await loadServedOnlySelections(PROJECT, EXPERIMENT, WINDOW, db, 1)).length, 1);
});

test("the trace links of Quality v2", async () => {
  const sightings = [
    { selectionId: "sel-1", occurredAt: new Date(hoursAgo(30)) },
    { selectionId: "sel-2", occurredAt: new Date(hoursAgo(20)) },
    { selectionId: "sel-3", occurredAt: new Date(hoursAgo(10)) },
    { selectionId: "sel-1", occurredAt: new Date(hoursAgo(1)) },
  ];
  const traces = await experimentTraceIds(PROJECT, EXPERIMENT, sightings, WINDOW, viewDb());
  assert.deepEqual([...traces.keys()].sort(), ["sel-1", "sel-2"]);
  const kept = await tracesWithSpans(PROJECT, ["trace-a", "trace-b", "trace-none"], viewDb());
  assert.deepEqual([...kept].sort(), ["trace-a", "trace-b"]);
});

function hoursAgo(hours: number): string {
  return new Date(NOW - hours * 3_600_000).toISOString();
}

let logId = 0;

/**
 * The records a shadow-tested partner emits, with the cases each read has to keep apart: a
 * comparison per search (two at one instant, one without a selection, one of another experiment,
 * one of another project, one outside the window), the `results` per arm (a retried copy, an arm
 * of spaces), `invocation` records (attributed or not, a rank, the tool in the raw attributes)
 * and `selection` records with and without a comparison.
 */
async function seedExperimentLogs(): Promise<void> {
  const rows: (NewOtelLog & { projectId: string })[] = [];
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
    rows.push({
      id: `bbbbbbbb-bbbb-4bbb-8bbb-${logId.toString(16).padStart(12, "0")}`,
      projectId: row.project ?? PROJECT,
      occurredAt: new Date(row.at),
      eventName: row.event,
      severityNumber: 9,
      experimentName: row.experiment === undefined ? EXPERIMENT : row.experiment,
      experimentArm: row.arm ?? null,
      experimentSelectionId: row.selection ?? null,
      traceId: row.trace ?? null,
      experimentAttrs: row.attrs ?? {},
      attributes: row.attributes ?? {},
    });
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

  await seedLogs(rows);
}

/** The database of the Quality v2 reads. */
function viewDb(): Parameters<typeof tracesWithSpans>[2] {
  return database.db as unknown as Parameters<typeof tracesWithSpans>[2];
}
