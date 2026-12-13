import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { listClosedTurnsPage } from "@/lib/ledger/closed-turns";
import type { TurnSourceFilter } from "@/lib/ledger/types";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import { loadAnalysisContext } from "@/lib/readings/trace-signals/signals/analysis-context";
import {
  type ComputeDeps,
  computeSignals,
  type SignalWindow,
  signalWindow,
} from "@/lib/readings/trace-signals/signals/compute";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  type Db,
  jobDeps,
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { linkRunsPage } from "@/lib/readings/trace-signals/signals/linked-runs-query";
import { fresh, times } from "@/lib/readings/trace-signals/signals/test-fixtures";
import { loadHealthPageModel } from "@/lib/views/health/page-model";
import { loadTasksInputs } from "@/lib/views/tasks/page-model";

/**
 * The detectors over one source of the project (FCI-83): an agent or an MCP server. The reading
 * of one source reads only its turns, and the reading with no source is the reading of today.
 */

const NOW = new Date("2026-09-02T00:00:00Z");
const MAGNET_TURNS = 130;
const CHAIN_TURNS = 25;

/** 130 turns where `create_task` rides into every list, then 25 runs of a find>assign chain. */
function fixtures() {
  return [
    ...times(MAGNET_TURNS, () =>
      fresh().search(["create_task", "search_tasks"]).invoke("search_tasks"),
    ),
    ...times(CHAIN_TURNS, () =>
      fresh()
        .search(["find_task"])
        .invoke("find_task")
        .search(["assign_task"])
        .invoke("assign_task"),
    ),
  ];
}

async function compute(db: Db, source?: TurnSourceFilter) {
  return computeSignals(PROJECT_ID, signalWindow(NOW, 30), {
    now: () => NOW,
    listPage: (p, range, _db, limit) => listClosedTurnsPage(p, range, db, limit),
    loadContext: (p, w, _db, options) => loadAnalysisContext(p, w, db, options),
    linkPage: (p, turns) => linkRunsPage(p, turns, db),
    ...(source ? { source } : {}),
  });
}

/** Gives the magnet turns to one agent and the chain turns to one MCP server. */
async function splitSources(client: PGlite): Promise<void> {
  await client.exec(`
    update trace_turns set agent_key = 'planner'
    where id in (select turn_id from trace_turn_steps where target_id = 'search_tasks');
    update trace_turns set mcp_server = 'tasks-mcp'
    where id in (select turn_id from trace_turn_steps where target_id = 'assign_task');
  `);
}

const kinds = (outcome: Awaited<ReturnType<typeof compute>>) =>
  outcome.result.signals.map((s) => `${s.kind}:${s.subjectKey}`).sort();

test("with no source the reading reads every turn of the project", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, fixtures());
  await splitSources(client);

  const all = await compute(db);

  assert.equal(all.result.turnsScanned, MAGNET_TURNS + CHAIN_TURNS);
  assert.ok(kinds(all).includes("magnet:create_task"));
  assert.ok(kinds(all).includes("sequence_chain:find_task>assign_task"));
});

test("a source that holds every turn reads the same as no source (differential)", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, fixtures());
  const before = await compute(db);
  await client.exec(`update trace_turns set agent_key = 'planner'`);

  const all = await compute(db);
  const planner = await compute(db, { agentKey: "planner" });

  assert.deepEqual(all.result.signals, before.result.signals);
  assert.deepEqual(all.result.summary, before.result.summary);
  assert.deepEqual(planner.result.signals, all.result.signals);
  assert.deepEqual(planner.result.summary, all.result.summary);
  assert.equal(planner.result.turnsScanned, all.result.turnsScanned);
});

test("an agent reads only its turns, and an MCP server only its own", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, fixtures());
  await splitSources(client);

  const planner = await compute(db, { agentKey: "planner" });
  const server = await compute(db, { mcpServer: "tasks-mcp" });
  const nobody = await compute(db, { agentKey: "nobody" });

  assert.equal(planner.result.turnsScanned, MAGNET_TURNS);
  assert.ok(kinds(planner).includes("magnet:create_task"));
  assert.ok(!kinds(planner).some((k) => k.startsWith("sequence_chain")));
  assert.equal(server.result.turnsScanned, CHAIN_TURNS);
  assert.ok(!kinds(server).includes("magnet:create_task"));
  assert.equal(nobody.result.turnsScanned, 0);
  assert.deepEqual(nobody.result.signals, []);
});

function boundCompute(db: Db) {
  return (projectId: string, window: SignalWindow, options: Partial<ComputeDeps>) =>
    computeSignals(projectId, window, {
      ...options,
      listPage: (p, range, _db, limit) => listClosedTurnsPage(p, range, db, limit),
      loadContext: (p, w, _db, o) => loadAnalysisContext(p, w, db, o),
      linkPage: (p, turns) => linkRunsPage(p, turns, db),
    });
}

async function healthModel(db: Db, source?: TurnSourceFilter) {
  return loadHealthPageModel(
    { projectId: PROJECT_ID, windowDays: 30, ...(source ? { source } : {}) },
    "production",
    {
      db,
      getLimits: async () => ({
        agentHealthSignalsShown: Infinity,
        agentHealthEvidenceTurns: 0,
        agentHealthWindowDays: 30,
      }),
      now: () => NOW,
      fixedWindowOn: async () => false,
      computeWindow: boundCompute(db),
    },
  );
}

test("Health for one source shows only the stored issues that its own turns raise", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, fixtures());
  await splitSources(client);
  await computeProjectTraceSignals(PROJECT_ID, { trigger: "manual" }, jobDeps(db, NOW));

  const all = await healthModel(db);
  const server = await healthModel(db, { mcpServer: "tasks-mcp" });
  const planner = await healthModel(db, { agentKey: "planner" });

  const kindsOf = (model: typeof all) => model.signals.map((s) => s.kind);
  assert.ok(kindsOf(all).includes("magnet"));
  assert.ok(kindsOf(all).includes("sequence_chain"));
  assert.ok(!kindsOf(server).includes("magnet"));
  assert.ok(kindsOf(planner).includes("magnet"));
  assert.ok(!kindsOf(planner).includes("sequence_chain"));
});

test("Tasks for one source are its own tasks, read again over the latest reading's window", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, fixtures());
  await splitSources(client);
  await computeProjectTraceSignals(PROJECT_ID, { trigger: "manual" }, jobDeps(db, NOW));
  const options = (source?: TurnSourceFilter) => ({
    read: <T>(_operation: string, read: (db: BoundReadDb) => Promise<T>) =>
      read(db as unknown as BoundReadDb),
    computeSource: (p: string, w: SignalWindow, s: TurnSourceFilter) =>
      boundCompute(db)(p, w, { source: s }),
    ...(source ? { source } : {}),
  });

  const all = await loadTasksInputs(PROJECT_ID, options());
  const server = await loadTasksInputs(PROJECT_ID, options({ mcpServer: "tasks-mcp" }));
  const planner = await loadTasksInputs(PROJECT_ID, options({ agentKey: "planner" }));

  const orders = (inputs: typeof all) =>
    ((inputs.stored as { items?: { typicalOrder: string[] }[] } | null)?.items ?? []).map((item) =>
      item.typicalOrder.join(">"),
    );
  assert.equal(all.run?.turnsScanned, MAGNET_TURNS + CHAIN_TURNS);
  assert.equal(server.run?.turnsScanned, CHAIN_TURNS);
  assert.equal(planner.run?.turnsScanned, MAGNET_TURNS);
  assert.ok(orders(all).includes("find_task>assign_task"));
  assert.ok(orders(server).includes("find_task>assign_task"));
  assert.ok(!orders(planner).includes("find_task>assign_task"));
});
