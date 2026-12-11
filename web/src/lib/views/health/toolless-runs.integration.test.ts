import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { defaultHealthDeps, healthOperations } from "@/lib/mcp/operations/health";
import { buildRegistry } from "@/lib/mcp/registry";
import type { Organization } from "@/lib/platform/organizations";
import {
  type Db,
  ORGANIZATION_ID,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { times } from "@/lib/readings/trace-signals/signals/test-fixtures";
import { type HealthPageModel, healthReadiness } from "@/lib/readings/trace-signals/view";
import { loadLedgerFacts } from "@/lib/views/health/ledger-facts-query";
import { loadHealthPageState } from "@/lib/views/health/page-state-load";
import { publicHealthModel } from "@/lib/views/health/public-model";
import {
  loadModel,
  READ_AT,
  type RunSpec,
  readHealth,
  sendRuns,
} from "@/lib/views/health/toolless-test-support";
import { stepReading } from "@/lib/views/run-steps/step-reading";

/**
 * Agent health of runs with no tool call (`toollessRunHealth`), from the OTLP export to the page
 * model and `get_agent_health`: Completed reads the run itself, the steps stand in for the empty
 * tool figures, and nothing asks for a tool span the project has no use for.
 */

const ok = (n: number): RunSpec[] => times(n, () => ({}));
const reported = (outcome: string, over: RunSpec = {}): RunSpec => ({
  ...over,
  attributes: { "ratel.run.outcome": outcome },
});

async function project(runs: readonly RunSpec[], unified = false): Promise<Db> {
  const { db } = await setupDb();
  await sendRuns(db, runs);
  await readHealth(db, { unifiedRunStatus: async () => unified });
  return db;
}

const tile = (model: HealthPageModel, key: string) => model.tiles.find((t) => t.key === key);
const completed = (model: HealthPageModel) => tile(model, "completed")?.sub;
const keys = (model: HealthPageModel) => model.tiles.map((t) => t.key);
const ended = (model: HealthPageModel) => model.score?.pillars.find((p) => p.pillar === "ended");

/** `get_agent_health` over the same model and the same page state as the page. */
async function agentHealth(db: Db, on: boolean) {
  const organization = { id: ORGANIZATION_ID, slug: "acme" } as unknown as Organization;
  const registry = buildRegistry(
    healthOperations({
      ...defaultHealthDeps,
      getOrganization: async () => organization,
      agentHealthEnabled: async () => true,
      loadProfile: async () => null,
      fixedWindowOn: async () => false,
      loadHealthModel: () => loadModel(db, on),
      listImports: async () => [],
      loadPageState: (input) => pageState(db, input.model),
      now: () => READ_AT,
    }),
  );
  const result = await dispatchOperation(
    "get_agent_health",
    { projectId: PROJECT_ID },
    {
      registry,
      auth: {
        kind: "api-key",
        projectId: PROJECT_ID,
        apiKeyId: "key-1",
        scopes: ["*"],
        organization: { id: ORGANIZATION_ID, slug: "acme", effectivePlan: "free" },
      },
    },
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  return (result as unknown as { data: Record<string, unknown> }).data;
}

function pageState(db: Db, model: Parameters<typeof loadHealthPageState>[0]["model"]) {
  return loadHealthPageState(
    {
      projectId: PROJECT_ID,
      organizationId: ORGANIZATION_ID,
      model,
      imports: [],
      planWindowDays: 30,
      readOnly: true,
    },
    {
      loadFacts: (projectId, options) => loadLedgerFacts(projectId, options, db),
      now: () => READ_AT,
    },
  );
}

test("only runs with no tool call, all completed: Completed counts them, and the steps replace the tool figures", async () => {
  const db = await project(ok(55));
  const model = await loadModel(db, true);
  assert.equal(healthReadiness(model), "ready");
  assert.equal(tile(model, "completed")?.value, 1);
  assert.equal(completed(model), "55 of 55 runs completed.");
  assert.deepEqual(keys(model), ["completed"], "no figure of tool calls");
  assert.deepEqual(model.shapes, []);
  assert.deepEqual(model.flow.nodes, []);

  const steps = stepReading(PROJECT_ID, model.noToolCalls!);
  assert.deepEqual(steps?.failed, [], "no step failed");
  assert.deepEqual(
    steps?.slow.map((s) => [s.label, s.ownMs ?? s.medianMs]),
    [
      ["price_order", 2_000],
      ["test-model", 1_000],
      ["load_order", 400],
    ],
    "by their own time, without the run's own span",
  );
  assert.equal(steps?.stepCount, 3);
  assert.equal(steps?.runs, 55);
  assert.equal(steps?.href, `/project/${PROJECT_ID}/tasks?view=steps`);
});

test("some runs failed, one was cut off: each is counted once, and the failed step is named", async () => {
  const db = await project([
    ...ok(50),
    ...times(4, () => ({ failed: true, stepFailed: true })),
    ...times(2, () => ({ attributes: { "error.type": "timeout" } })),
    { cutOff: true },
  ]);
  const model = await loadModel(db, true);
  assert.equal(completed(model), "50 of 57 runs completed; 1 aborted with no answer.");
  assert.deepEqual(
    model.noToolCalls?.steps?.failed.map((s) => [s.label, s.failed, s.calls]),
    [["price_order", 4, 57]],
  );
  assert.deepEqual(ended(model), { pillar: "ended", good: 1 - 7 / 57, n: 57 }, "the score agrees");
});

test("the customer's reported outcome comes before the span status", async () => {
  const db = await project([
    ...ok(50),
    reported("completed", { failed: true }),
    reported("failed"),
    reported("completed", { cutOff: true }),
    reported("stopped", { failed: true }),
  ]);
  // The stopped run leaves the base: 50 + 2 reported completed, of 53.
  assert.equal(completed(await loadModel(db, true)), "52 of 53 runs completed.");
});

test("with unifiedRunStatus, the shared failed-run rule decides these runs too", async () => {
  const db = await project([...ok(50), reported("completed", { failed: true })], true);
  assert.equal(completed(await loadModel(db, true)), "50 of 51 runs completed.");
});

test("a project with both kinds: Completed covers both, every other figure stays", async () => {
  const db = await project([
    ...ok(30),
    ...times(3, () => ({ failed: true })),
    ...times(25, () => ({ tool: "ok" as const })),
    ...times(5, () => ({ tool: "failed" as const })),
  ]);
  const off = await loadModel(db, false);
  const on = await loadModel(db, true);
  assert.equal(completed(off), "25 of 30 runs completed.");
  assert.equal(completed(on), "55 of 63 runs completed.");
  assert.deepEqual(keys(on), ["completed", "failed_calls", "wasted_calls", "round_trips"]);
  assert.deepEqual(on.tiles.slice(1), off.tiles.slice(1));
  assert.deepEqual(on.shapes, off.shapes);
  assert.deepEqual(on.flow, off.flow);
  assert.deepEqual(on.setup, off.setup);
  assert.equal(on.noToolCalls, undefined, "one tool call keeps the tool figures");
});

test("a project whose runs all call tools reads the same with the switch on", async () => {
  const db = await project([
    ...times(50, () => ({ tool: "ok" as const })),
    ...times(5, () => ({ tool: "failed" as const, failed: true })),
  ]);
  const { runSpans, ...on } = await loadModel(db, true);
  assert.equal(runSpans, true);
  assert.deepEqual(on, await loadModel(db, false));
});

test("the switch off: the page, its score and get_agent_health read as before", async () => {
  const db = await project([...ok(50), { failed: true }]);
  const model = await loadModel(db, false);
  assert.deepEqual(keys(model), ["completed", "failed_calls", "wasted_calls"]);
  assert.equal(completed(model), "0 of 0 runs completed.");
  assert.equal(model.shapes.length, 6);
  assert.equal(ended(model), undefined);
  assert.equal("noToolCalls" in model || "runSpans" in model, false);
  assert.ok(model.setup?.facts.some((f) => f.key === "otel_tool_spans" && f.status === "off"));
  const data = await agentHealth(db, false);
  assert.equal("steps" in data, false);
  assert.equal((data.shapes as unknown[]).length, 6);
});

test("get_agent_health gives the page's figures, steps and state", async () => {
  const db = await project([...ok(50), ...times(4, () => ({ failed: true, stepFailed: true }))]);
  const model = await loadModel(db, true);
  const data = await agentHealth(db, true);
  const tiles = data.tiles as { key: string; sub: string; value: number }[];
  assert.deepEqual(
    tiles.map((t) => [t.key, t.sub]),
    [["completed", completed(model)]],
  );
  assert.deepEqual(data.shapes, []);
  const page = stepReading(PROJECT_ID, model.noToolCalls!)!;
  const steps = data.steps as typeof page;
  assert.deepEqual(
    steps.slow.map((s) => [s.label, s.ownMs, s.medianMs]),
    page.slow.map((s) => [s.label, s.ownMs, s.medianMs]),
  );
  assert.deepEqual(
    steps.failed.map((s) => [s.label, s.failures, s.calls, s.failureShare]),
    [["price_order", 4, 54, 0.0741]],
  );
  assert.equal((data.state as { kind: string }).kind, "ready");
});

test("the setup card asks a project with no tool call for nothing a tool call carries", async () => {
  const db = await project(ok(55));
  const asked = (await loadModel(db, true)).setup?.facts.filter((f) => f.status !== "on");
  assert.deepEqual(
    asked?.map((f) => f.key),
    ["otel_content"],
  );
});

test("the public copy keeps the figure and drops the step names", async () => {
  const db = await project(ok(55));
  const shared = publicHealthModel(await loadModel(db, true));
  assert.equal(completed(shared), "55 of 55 runs completed.");
  assert.equal(shared.noToolCalls?.steps, null);
  assert.doesNotMatch(JSON.stringify(shared), /price_order|load_order/);
});

test("a reading stored before the counts still shows, as it did, with the switch on", async () => {
  const db = await project(ok(55));
  await db.execute(sql`
    update trace_signal_runs set summary = jsonb_set(summary, '{daily}', (
      select jsonb_agg(day - 'toolless') from jsonb_array_elements(summary -> 'daily') as day
    ))`);
  const { runSpans: _runSpans, ...on } = await loadModel(db, true);
  assert.equal(completed(on), "0 of 0 runs completed.");
  assert.deepEqual(on, await loadModel(db, false));
});

test("the fixed window counts them too, with the steps of the signal run's window", async () => {
  const db = await project(ok(55));
  const { computeSignals } = await import("@/lib/readings/trace-signals/signals/compute");
  const { jobDeps } = await import("@/lib/readings/trace-signals/signals/integration-support");
  const compute = jobDeps(db, READ_AT).compute ?? computeSignals;
  const model = await loadModel(db, true, {
    fixedWindowOn: async () => true,
    computeWindow: (id, window, options) => compute(id, window, options),
    workflowMining: async () => null,
  });
  assert.equal(completed(model), "55 of 55 runs completed.");
  assert.equal(model.noToolCalls?.steps?.runs, 55);
});

test("the score's change compares only readings that counted the same runs", async () => {
  const { db } = await setupDb();
  await sendRuns(db, [...ok(50), ...times(10, () => ({ failed: true }))]);
  const at = (hours: number) => new Date(READ_AT.getTime() + hours * 3_600_000);
  // The first reading is an early one, which stores no score.
  await readHealth(db, { at: at(0) });
  await readHealth(db, { at: at(1), toollessRuns: async () => false });
  await readHealth(db, { at: at(2), toollessRuns: async () => true });
  const score = (await loadModel(db, true)).score;
  assert.equal(score?.change, null, "the reading before did not count these runs");
  await readHealth(db, { at: at(3), toollessRuns: async () => true });
  assert.equal((await loadModel(db, true)).score?.change, 0);
});

test("model calls with no run span: the page asks for a run span or a tool call", async () => {
  const { db } = await setupDb();
  await sendRuns(
    db,
    times(5, () => ({ noRunSpan: true })),
  );
  const off = await loadModel(db, false);
  assert.equal(off.waitingOn, "tool_spans");
  assert.equal(off.runSpans, undefined);
  assert.deepEqual((await agentHealth(db, false)).state, {
    kind: "tool_spans",
    title: "",
    body: "",
  });

  const on = await loadModel(db, true);
  assert.equal(on.waitingOn, "tool_spans");
  const state = (await agentHealth(db, true)).state as {
    kind: string;
    title: string;
    body: string;
  };
  assert.equal(state.title, "Model calls arrive, but no runs");
  assert.match(state.body, /invoke_agent or invoke_workflow/);
  const without = await loadModel(db, true, { runSpansMakeRuns: async () => false });
  assert.equal(without.runSpans, undefined, "a run span makes no run without toolRunInsights");
});

test("a run span that no build has read yet: nothing more is asked for", async () => {
  const { db } = await setupDb();
  await sendRuns(db, ok(3), { build: false });
  assert.equal((await loadModel(db, true)).waitingOn, undefined);
  assert.equal((await loadModel(db, false)).waitingOn, "tool_spans", "as before");
});

test("fewer runs than a reading needs: too few, and no request for tool spans", async () => {
  const db = await project(ok(8));
  const model = await loadModel(db, true);
  assert.equal(healthReadiness(model), "collecting");
  assert.equal(tile(model, "completed")?.value, null, "no figure under the floor");
  const state = await pageState(db, model);
  assert.equal(state?.kind, "too_few");
  const data = await agentHealth(db, true);
  assert.equal((data.state as { kind: string }).kind, "too_few");
  assert.doesNotMatch(JSON.stringify(data.state), /tool/);
});
