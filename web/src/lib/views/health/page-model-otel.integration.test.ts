import assert from "node:assert/strict";
import { test } from "node:test";
import { turn } from "@/lib/ledger/test-support";
import { createFreshPGlite } from "@/lib/platform/db/test-support";
import type { AgentHealthLimits } from "@/lib/platform/entitlements";
import { loadSucceededTools } from "@/lib/readings/trace-signals/signals/analysis-context";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  computeOn,
  type Db,
  jobDeps,
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { fresh, times } from "@/lib/readings/trace-signals/signals/test-fixtures";
import { healthReadiness } from "@/lib/readings/trace-signals/view";
import { saveLabel } from "@/lib/readings/trace-signals/workflows/label-queries";
import { loadHealthPageModel, type PageModelDeps } from "@/lib/views/health/page-model";

/**
 * The page for a project that only sends OpenTelemetry, read back through the
 * loader from a real schema: the source mode from the run's turn mix, the
 * OTel band and shapes, journeys starting at the agent, and the stored
 * workflows, named by a model-written label when one exists.
 */

const NOW = new Date("2026-09-02T00:00:00Z");
const PLUS: AgentHealthLimits = {
  agentHealthSignalsShown: Infinity,
  agentHealthEvidenceTurns: 3,
  agentHealthWindowDays: 30,
};

function load(db: Db, over: Partial<PageModelDeps> = {}) {
  return loadHealthPageModel({ projectId: PROJECT_ID, windowDays: 7 }, "production", {
    db,
    getLimits: async () => PLUS,
    now: () => NOW,
    computeWindow: computeOn(db),
    ...over,
  });
}

/** The page over the stored issues alone: the shown window's reading could not finish. */
const storedOnly: Partial<PageModelDeps> = {
  computeWindow: async () => {
    throw new Error("over the time budget");
  },
};

/** A release that sometimes fails at its third step, and a plain lookup. */
function otelRuns() {
  return [
    ...times(40, (i) =>
      turn({ lane: "otlp", traceId: `rel-${i}`, session: `rel-${i}` })
        .end("find_pr")
        .end("link_pr")
        .end("notify"),
    ),
    ...times(12, (i) =>
      turn({ lane: "otlp", traceId: `bad-${i}`, session: `bad-${i}` })
        .end("find_pr")
        .end("link_pr")
        .error("notify"),
    ),
    ...times(20, (i) =>
      turn({ lane: "otlp", traceId: `one-${i}`, session: `one-${i}` }).end("lookup"),
    ),
  ];
}

test("an OpenTelemetry-only project reads as otel, with its own band, shapes, journeys and workflows", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, otelRuns());
  await client.exec(
    `update trace_events set ingest_source = 'otlp', payload = '{"derived_from":"otlp"}'::jsonb`,
  );
  await computeProjectTraceSignals(PROJECT_ID, { trigger: "manual" }, jobDeps(db, NOW));

  const model = await load(db);
  assert.equal(healthReadiness(model), "ready");
  assert.equal(model.sourceMode, "otel");
  assert.deepEqual(
    model.tiles.map((t) => t.key),
    ["completed", "failed_calls", "wasted_calls"],
    "no model calls were sent",
  );
  // A failed last tool call does not fail the run (RP-1797): no root failed, every run completed.
  assert.equal(model.tiles[0]!.value, 1);
  assert.ok(model.shapes.every((s) => s.shape.startsWith("otel_")));
  assert.equal(model.shapes.find((s) => s.shape === "otel_chain")?.count, 40);
  assert.equal(model.shapes.find((s) => s.shape === "otel_failed")?.count, 12);
  assert.equal(model.shapes.find((s) => s.shape === "otel_direct")?.count, 20);
  assert.ok(model.flow.journey?.paths.every((p) => p.start === "agent"));
  assert.deepEqual(
    model.captureUnlocks.map((u) => u.key),
    ["otel_content", "otel_tool_definitions", "otel_conversation_id"],
  );

  const release = model.workflows?.items[0];
  assert.ok(release, "the release is mined as a workflow");
  assert.deepEqual(release.focusTools, ["find_pr", "link_pr", "notify"]);
  assert.equal(release.runs, 52);
  assert.equal(release.name, "find_pr > link_pr > notify", "named by its tools without a label");

  await saveLabel(
    PROJECT_ID,
    {
      workflowId: release.id,
      inputHash: "h",
      name: "Ship a release",
      description: "Links the PR and tells the team.",
      icon: "rocket",
      model: "test",
    },
    db,
  );
  const named = await load(db);
  assert.equal(named.workflows?.items[0]?.name, "Ship a release");
  assert.equal(named.workflows?.items[0]?.description, "Links the PR and tells the team.");
  assert.equal(named.workflows?.items[0]?.icon, "rocket", "the row carries the label's icon");
  assert.equal(model.workflows?.items[0]?.icon, "workflow", "the default icon without a label");
});

test("an SDK project with a few OTLP turns too keeps the SDK page, marked mixed", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, [
    ...times(60, () => fresh().search(["a"]).invoke("a")),
    ...times(3, (i) => turn({ lane: "otlp", traceId: `t-${i}`, session: `t-${i}` }).end("a")),
  ]);
  await computeProjectTraceSignals(PROJECT_ID, { trigger: "manual" }, jobDeps(db, NOW));
  const model = await load(db);
  assert.equal(model.sourceMode, "mixed");
  assert.deepEqual(
    model.tiles.map((t) => t.key),
    ["top_5", "detours", "junk", "wasted_calls"],
  );
  assert.equal(model.shapes.length, 6);
});

test("a broken label read never fails the page: names fall back to the tools", async () => {
  const { client, db } = await setupDb(createFreshPGlite);
  await seedLedger(client, db, otelRuns());
  await computeProjectTraceSignals(PROJECT_ID, { trigger: "manual" }, jobDeps(db, NOW));
  await client.exec("drop table trace_workflow_labels");
  const model = await load(db);
  assert.equal(model.workflows?.items[0]?.name, "find_pr > link_pr > notify");
});

test("a stored unknown_tool about an existing tool is told as such, stays on the page and costs no points", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, otelRuns());
  await client.exec(
    `update trace_events set ingest_source = 'otlp', payload = '{"derived_from":"otlp"}'::jsonb`,
  );
  await computeProjectTraceSignals(PROJECT_ID, { trigger: "manual" }, jobDeps(db, NOW));
  const seen = NOW.toISOString();
  const seed = (toolId: string) =>
    client.query(
      `insert into trace_signals (project_id, kind, subject_kind, subject_key, subject, status, severity, impact, n, metrics, evidence, first_seen_at, last_seen_at)
       values ($1, 'unknown_tool', 'tool', $2, $3::jsonb, 'open', 0.3, 8, 8, '{"route":"show_turns","unknown":8,"calls":8,"byError":0,"byMenu":8,"share":1,"low":0.6,"high":1}', '{"totalTurns":8}', $4, $4)`,
      [PROJECT_ID, toolId, JSON.stringify({ ids: [toolId], entryKind: "tool" }), seen],
    );
  // Seeded issues the detectors never raise: the page reads them from storage.
  const before = (await load(db, storedOnly)).score?.value;

  await seed("lookup");
  assert.equal(
    (await load(db, storedOnly)).score?.value,
    before,
    "a tool whose calls ran costs no points",
  );
  await seed("ghost_tool");
  const model = await load(db, storedOnly);
  assert.ok(model.score!.value < before!, "a tool nothing vouches for still costs points");

  const signals = new Map(
    model.signals
      .filter((signal) => signal.kind === "unknown_tool")
      .map((signal) => [signal.subject.key, signal]),
  );
  assert.equal(
    signals.get("lookup")?.claim,
    "lookup returned without an error but was missing from the captured tool list.",
  );
  assert.equal(signals.get("lookup")?.toolStanding, "succeeded");
  assert.equal(
    signals.get("ghost_tool")?.claim,
    "The agent calls ghost_tool, a tool that was not in the list it was given.",
  );
  assert.equal(signals.get("ghost_tool")?.toolStanding, undefined);
  await client.close();
});

test("an ok call whose result says the tool does not exist does not vouch for it", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, otelRuns());
  await client.exec(
    `update trace_events set ingest_source = 'otlp', payload = '{"derived_from":"otlp"}'::jsonb`,
  );
  await client.exec(
    `update trace_events set payload = '{"derived_from":"otlp","result_no_such_tool":true}'::jsonb where tool_id = 'lookup'`,
  );
  const window = { windowStart: new Date(NOW.getTime() - 30 * 86_400_000), windowEnd: NOW };
  assert.deepEqual(
    [...(await loadSucceededTools(PROJECT_ID, ["lookup", "find_pr"], window, db))],
    ["find_pr"],
  );
  await client.close();
});
