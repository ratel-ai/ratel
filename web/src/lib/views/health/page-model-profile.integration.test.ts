import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { type TurnFixture, turn } from "@/lib/ledger/test-support";
import type { AgentHealthLimits } from "@/lib/platform/entitlements";
import { loadLatestSetup, projectProfileFor } from "@/lib/readings/trace-signals/profile-store";
import { readRunSteps } from "@/lib/readings/trace-signals/run-steps/read";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  type Db,
  jobDeps,
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { times } from "@/lib/readings/trace-signals/signals/test-fixtures";
import { loadHealthPageModel } from "@/lib/views/health/page-model";

/**
 * An agent host end to end (RTL-410): Beluga MCP's shape (an `invoke_agent`
 * root per run with the calls it made, no model spans) through the signal run
 * and back out of the page loader. The run stores the profile, Completed counts
 * runs that failed on their own, the release that fails more is found, and the page asks an agent host for what it can send.
 */

const NOW = new Date("2026-09-02T00:00:00Z");
const PLUS: AgentHealthLimits = {
  agentHealthSignalsShown: Infinity,
  agentHealthEvidenceTurns: 3,
  agentHealthWindowDays: 30,
};
let spanCounter = 0;

async function rootSpan(
  client: PGlite,
  fixture: TurnFixture,
  traceId: string,
  root: { version: string; failed: boolean },
): Promise<void> {
  const at = fixture.rows()[0]!.occurredAt!.toISOString();
  const insert = async (parent: string | null, operation: string, attributes: object) => {
    spanCounter += 1;
    const spanId = spanCounter.toString(16).padStart(16, "0");
    await client.query(
      `insert into otel_spans (id, project_id, trace_id, span_id, parent_span_id, name, kind, span_class, started_at, ended_at, duration_ms, status_code, operation_name, attributes)
       values ($1, $2, $3, $4, $5, $6, 1, 'other', $7, $7, 10, 0, $6, $8::jsonb)`,
      [
        `00000000-0000-4000-8000-${spanCounter.toString().padStart(12, "0")}`,
        PROJECT_ID,
        traceId,
        spanId,
        parent,
        operation,
        at,
        JSON.stringify(attributes),
      ],
    );
    return spanId;
  };
  const id = await insert(null, "invoke_agent", {
    "service.version": root.version,
    "ratel.run.outcome": root.failed ? "failed" : "ok",
  });
  await insert(id, "execute_tool", { "gen_ai.agent.name": "codex" });
}

async function agentHost(client: PGlite, db: Db): Promise<void> {
  const runs = [
    ...times(40, () => ({ version: "2.0.0", failed: false })),
    ...times(20, () => ({ version: "1.0.0", failed: true })),
    ...times(20, () => ({ version: "1.0.0", failed: false })),
  ];
  const fixtures = runs.map((_, i) =>
    turn({ lane: "otlp", traceId: `host-${i}`, session: `conv-${i % 10}` })
      .end("task_get")
      .end("plan_update"),
  );
  await seedLedger(client, db, fixtures);
  await client.exec(
    `update trace_events set ingest_source = 'otlp', payload = '{"derived_from":"otlp"}'::jsonb`,
  );
  for (const [i, run] of runs.entries()) await rootSpan(client, fixtures[i]!, `host-${i}`, run);
}

/** The signal run's deps with `runSteps` decided, its spans read from the test database. */
const withFlows = (db: Db, on: boolean) => ({
  ...jobDeps(db, NOW),
  runStepsEnabled: async () => on,
  readRunSteps: (projectId: string, window: { start: Date; end: Date }) =>
    readRunSteps(projectId, window, db),
});

test("runSteps on: content read from the steps, Completed counts a run's own failure, the failing release found", async () => {
  const { client, db } = await setupDb();
  await agentHost(client, db);
  await computeProjectTraceSignals(PROJECT_ID, { trigger: "manual" }, withFlows(db, true));

  const profile = await projectProfileFor(PROJECT_ID, null, {
    runStepsEnabled: async () => true,
    setup: (id) => loadLatestSetup(id, db),
  });
  assert.deepEqual(profile, { content: "none_by_design" }, "no model call, and no kind");

  const model = await loadHealthPageModel(
    { projectId: PROJECT_ID, windowDays: 7, profile },
    "production",
    { db, getLimits: async () => PLUS, now: () => NOW },
  );
  const completed = model.tiles.find((t) => t.key === "completed");
  assert.equal(completed?.value, 60 / 80, "20 runs failed on their own though every call worked");

  const keys = model.setup?.facts.map((f) => f.key) ?? [];
  assert.ok(!keys.includes("otel_content"), "never asked for content");
  assert.ok(!keys.includes("otel_model_calls"), "never asked for model calls");
  assert.ok(!keys.includes("otel_tool_definitions"), "never asked for tool definitions");

  const release = model.signals.find((s) => s.kind === "release_failing");
  assert.ok(release, "the release that fails more is an issue");
  assert.match(release.claim, /1\.0\.0/);
});

test("runSteps off: as before #571, no step sequences, no run-level issue, Completed by the calls", async () => {
  const { client, db } = await setupDb();
  await agentHost(client, db);
  await computeProjectTraceSignals(PROJECT_ID, { trigger: "manual" }, withFlows(db, false));

  const [run] = (
    await client.query<{ summary: { runSteps?: unknown; profile?: unknown; setup?: unknown } }>(
      "select summary from trace_signal_runs where status = 'completed'",
    )
  ).rows;
  assert.ok(run?.summary.setup, "the setup facts are read as before");
  assert.equal(run?.summary.runSteps, undefined);
  assert.equal(run?.summary.profile, undefined, "no project kind is ever stored");

  const model = await loadHealthPageModel({ projectId: PROJECT_ID, windowDays: 7 }, "production", {
    db,
    getLimits: async () => PLUS,
    now: () => NOW,
  });
  assert.equal(model.profile, undefined);
  assert.equal(
    model.signals.find((s) => s.kind === "release_failing"),
    undefined,
    "no run-level issue with the flag off",
  );
  const completed = model.tiles.find((t) => t.key === "completed");
  assert.equal(completed?.value, 1, "a run's own root failure does not count: every call worked");
});
