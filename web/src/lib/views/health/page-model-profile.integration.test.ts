import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import { type TurnFixture, turn } from "@/lib/ledger/test-support";
import { seedSpans } from "@/lib/platform/clickhouse/seed/test-support";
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

/** The run's root span and one tool span under it, as OTLP ingest stores them. */
function rootSpans(
  fixture: TurnFixture,
  traceId: string,
  root: { version: string; failed: boolean },
): (NewOtelSpan & { projectId: string })[] {
  const at = fixture.rows()[0]!.occurredAt!;
  const span = (parent: string | null, operation: string, attributes: Record<string, unknown>) => {
    spanCounter += 1;
    return {
      id: `00000000-0000-4000-8000-${spanCounter.toString().padStart(12, "0")}`,
      projectId: PROJECT_ID,
      traceId,
      spanId: spanCounter.toString(16).padStart(16, "0"),
      parentSpanId: parent,
      name: operation,
      kind: 1,
      spanClass: "other",
      startedAt: at,
      endedAt: at,
      durationMs: 10,
      statusCode: 0,
      operationName: operation,
      attributes,
    };
  };
  const rootRow = span(null, "invoke_agent", {
    "service.version": root.version,
    "ratel.run.outcome": root.failed ? "failed" : "ok",
  });
  return [rootRow, span(rootRow.spanId, "execute_tool", { "gen_ai.agent.name": "codex" })];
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
  await seedLedger(client, db, fixtures, (row) => ({
    ...row,
    ingestSource: "otlp",
    payload: { derived_from: "otlp" },
  }));
  await seedSpans(runs.flatMap((run, i) => rootSpans(fixtures[i]!, `host-${i}`, run)));
}

/** The signal run's deps, its spans read from the test database. */
const withFlows = (db: Db) => ({
  ...jobDeps(db, NOW),
  readRunSteps: (projectId: string, window: { start: Date; end: Date }) =>
    readRunSteps(projectId, window, db),
});

test("content read from the steps, Completed counts a run's own failure, the failing release found", async () => {
  const { client, db } = await setupDb();
  await agentHost(client, db);
  await computeProjectTraceSignals(PROJECT_ID, { trigger: "manual" }, withFlows(db));

  const profile = await projectProfileFor(PROJECT_ID, {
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
