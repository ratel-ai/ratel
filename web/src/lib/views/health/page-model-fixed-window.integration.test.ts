import assert from "node:assert/strict";
import { test } from "node:test";
import { listClosedTurnsPage } from "@/lib/ledger/closed-turns";
import type { AgentHealthLimits } from "@/lib/platform/entitlements";
import { loadAnalysisContext } from "@/lib/readings/trace-signals/signals/analysis-context";
import { computeSignals } from "@/lib/readings/trace-signals/signals/compute";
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
import type { HealthPageModel } from "@/lib/readings/trace-signals/view";
import {
  createFixedWindowCache,
  type FixedWindowCache,
} from "@/lib/views/health/fixed-window-cache";
import { loadHealthPageModel, type PageModelDeps } from "@/lib/views/health/page-model";

/**
 * `healthFixedWindow` (RP-1800): the issues of a 7-day view read only that week. The signal run
 * reads 30 days; with the flag on, the page runs the detectors again over the shown window.
 *
 * Differential: the 7-day view of a project with an older month behind its week must tell the
 * same issues, with the same figures, as a project that only has that week.
 */

const NOW = new Date("2026-09-02T00:00:00Z");
/** Inside the signal run's 30 days, outside the 7-day view. */
const OLD = new Date("2026-08-15T09:00:00Z");
const PLUS: AgentHealthLimits = {
  agentHealthSignalsShown: Infinity,
  agentHealthEvidenceTurns: 0,
  agentHealthWindowDays: 30,
};

/** This week: create_task rides into most lists and is never picked (a magnet). */
function thisWeek() {
  return [
    ...times(130, () =>
      fresh()
        .search(["create_task", "search_tasks"], { query: "find my open tasks" })
        .invoke("search_tasks"),
    ),
    ...times(25, () =>
      fresh()
        .search(["find_task"])
        .invoke("find_task")
        .search(["assign_task"])
        .invoke("assign_task"),
    ),
  ];
}

/** Two weeks before: more lists with create_task, still never picked. */
function weeksBefore() {
  return times(200, (i) =>
    fresh({ start: new Date(OLD.getTime() + i * 60_000) })
      .search(["create_task", "search_tasks"], { query: "find my open tasks" })
      .invoke("search_tasks"),
  );
}

function windowDeps(db: Db, on: boolean): Partial<PageModelDeps> {
  return {
    db,
    getLimits: async () => PLUS,
    now: () => NOW,
    fixedWindowOn: async () => on,
    computeWindow: (projectId, window, options) =>
      computeSignals(projectId, window, {
        ...options,
        listPage: (p, range, _db, limit) => listClosedTurnsPage(p, range, db, limit),
        loadContext: (p, w, _db, options) => loadAnalysisContext(p, w, db, options),
        linkPage: (p, turns) => linkRunsPage(p, turns, db),
      }),
  };
}

async function readingOf(
  fixtures: ReturnType<typeof thisWeek>,
  on: boolean,
): Promise<HealthPageModel> {
  const { client, db } = await setupDb();
  await seedLedger(client, db, fixtures);
  await fullReading(db);
  return loadHealthPageModel(
    { projectId: PROJECT_ID, windowDays: 7 },
    "production",
    windowDeps(db, on),
  );
}

/** The signal job's full reading: its first run reads a quick week, the next the plan's 30 days. */
async function fullReading(db: Db): Promise<void> {
  for (const trigger of ["manual", "full_reading"] as const) {
    await computeProjectTraceSignals(PROJECT_ID, { trigger }, jobDeps(db, NOW));
  }
}

const figures = (model: HealthPageModel) =>
  model.signals.map((s) => ({ kind: s.kind, claim: s.claim, n: s.n, figure: s.figure.display }));

test("flag on: a 7-day view tells its issues from that week only, as a project with only that week", async () => {
  const weekOnly = await readingOf(thisWeek(), true);
  const withOlder = await readingOf([...weeksBefore(), ...thisWeek()], true);
  assert.ok(
    weekOnly.signals.some((s) => s.kind === "magnet"),
    "the week has a magnet",
  );
  assert.deepEqual(figures(withOlder), figures(weekOnly));
  assert.equal(withOlder.signalWindowDays, 7, "no 'last 30 days' label: the issues read the week");
});

test("flag on: the reading names its window, the turns it read and when", async () => {
  const model = await readingOf([...weeksBefore(), ...thisWeek()], true);
  assert.deepEqual(model.figureBasis, {
    window: { since: "2026-08-26T00:00:00.000Z", until: NOW.toISOString() },
    turnsScanned: 155,
    computedAt: NOW.toISOString(),
  });
  assert.equal(model.turns, 155);
});

test("flag on: a custom since/until reads that range", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, [...weeksBefore(), ...thisWeek()]);
  await fullReading(db);
  const since = new Date("2026-08-14T00:00:00Z");
  const until = new Date("2026-08-21T00:00:00Z");
  const model = await loadHealthPageModel(
    { projectId: PROJECT_ID, windowDays: 7, range: { since, until } },
    "production",
    windowDeps(db, true),
  );
  assert.deepEqual(model.figureBasis?.window, {
    since: since.toISOString(),
    until: until.toISOString(),
  });
  assert.equal(model.figureBasis?.turnsScanned, 200);
});

test("flag off: the issues read the signal run's window, as before, and no basis is added", async () => {
  const off = await readingOf([...weeksBefore(), ...thisWeek()], false);
  const weekOnly = await readingOf(thisWeek(), true);
  assert.equal(off.figureBasis, undefined);
  assert.ok((off.signalWindowDays ?? 0) > 7, "the run's own span, labelled on the page");
  assert.notDeepEqual(figures(off), figures(weekOnly), "the month's figures, not the week's");
});

/** The real detectors, counting how often they run. */
function countingDeps(db: Db, cache: FixedWindowCache, waitForColdReading: boolean) {
  const base = windowDeps(db, true);
  let runs = 0;
  const deps: Partial<PageModelDeps> = {
    ...base,
    fixedWindowCache: cache,
    waitForColdReading,
    computeWindow: (projectId, window, options) => {
      runs += 1;
      return base.computeWindow?.(projectId, window, options) ?? Promise.reject(new Error("none"));
    },
  };
  return { deps, runs: () => runs };
}

const newCache = () => createFixedWindowCache({ freshMs: 60_000, staleMs: 600_000, max: 10 });

test("with the cache: later loads reuse the window's reading, the detectors run once", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, [...weeksBefore(), ...thisWeek()]);
  await fullReading(db);
  const { deps, runs } = countingDeps(db, newCache(), true);
  const load = () =>
    loadHealthPageModel({ projectId: PROJECT_ID, windowDays: 7 }, "production", deps);
  const first = await load();
  const second = await load();
  const third = await load();
  assert.equal(runs(), 1);
  assert.deepEqual(figures(second), figures(first));
  assert.deepEqual(third.figureBasis, first.figureBasis);
  assert.equal(first.figureBasis?.turnsScanned, 155, "the week's reading");
});

test("with the cache, not waiting: a cold load shows the stored issues now, the next one the week", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, [...weeksBefore(), ...thisWeek()]);
  await fullReading(db);
  const { deps, runs } = countingDeps(db, newCache(), false);
  const cold = await loadHealthPageModel(
    { projectId: PROJECT_ID, windowDays: 7 },
    "production",
    deps,
  );
  assert.ok((cold.signalWindowDays ?? 0) > 7, "the stored run's window, labelled as such");
  assert.equal(runs(), 1, "the reading started in the background");
  // A load that waits joins the reading already running instead of starting its own.
  const warm = await loadHealthPageModel({ projectId: PROJECT_ID, windowDays: 7 }, "production", {
    ...deps,
    waitForColdReading: true,
  });
  assert.equal(warm.signalWindowDays, 7);
  assert.equal(warm.figureBasis?.turnsScanned, 155);
  assert.equal(runs(), 1);
});

test("with the cache: an explicit range is read as asked, never from the cache", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, [...weeksBefore(), ...thisWeek()]);
  await fullReading(db);
  const { deps, runs } = countingDeps(db, newCache(), true);
  const since = new Date("2026-08-14T00:00:00Z");
  const until = new Date("2026-08-21T00:00:00Z");
  await loadHealthPageModel({ projectId: PROJECT_ID, windowDays: 7 }, "production", deps);
  const ranged = await loadHealthPageModel(
    { projectId: PROJECT_ID, windowDays: 7, range: { since, until } },
    "production",
    deps,
  );
  assert.equal(runs(), 2);
  assert.equal(ranged.figureBasis?.turnsScanned, 200);
});
