import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { TURN_IDLE_CLOSE_MS } from "@/lib/ledger/constants";
import { resolveWindowDays, signalWindow } from "@/lib/readings/trace-signals/signals/compute";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  type Db,
  jobDeps,
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import {
  enqueueComputeJob,
  latestRunByProject,
  listOutgrownReadings,
  listSweepCandidates,
  type RunTrigger,
  reapAllStaleSignalRuns,
  startSignalRun,
} from "@/lib/readings/trace-signals/signals/queries";
import { fresh, times } from "@/lib/readings/trace-signals/signals/test-fixtures";
import {
  CLOSED_SINCE_SLACK_MS,
  dueSignalProjects,
  effectiveLastRunAt,
  GROWTH_CHECK_EVERY_MS,
  GROWTH_FACTOR,
  GROWTH_READ_GAP_MS,
  growthChecks,
  MAX_SIGNAL_RUNS_PER_TICK,
  THIN_RUN_RETRY_MS,
} from "@/lib/readings/trace-signals/sweep";
import { sweepTraceSignals } from "@/lib/readings/trace-signals/sweep-service";

const HOUR = 60 * 60_000;
const NOW = new Date("2026-09-02T00:00:00Z");

test("the rotation: never-run first, live runs skipped, thin runs and first readings retried once turns close", () => {
  assert.equal(
    THIN_RUN_RETRY_MS,
    TURN_IDLE_CLOSE_MS + 5 * 60_000,
    "the idle-close window plus five minutes, not an hour",
  );
  const ago = (ms: number) => new Date(NOW.getTime() - ms);
  const latest = new Map([
    [
      "daily-old",
      { at: ago(25 * HOUR), status: "completed", turnsScanned: 500, trigger: "scheduled" },
    ],
    [
      "daily-fresh",
      {
        at: ago(THIN_RUN_RETRY_MS + 60_000),
        status: "completed",
        turnsScanned: 500,
        trigger: "scheduled",
      },
    ],
    [
      "thin",
      {
        at: ago(THIN_RUN_RETRY_MS + 60_000),
        status: "completed",
        turnsScanned: 12,
        trigger: "scheduled",
      },
    ],
    [
      "thin-fresh",
      {
        at: ago(THIN_RUN_RETRY_MS - 60_000),
        status: "completed",
        turnsScanned: 12,
        trigger: "scheduled",
      },
    ],
    // A first reading over the first 96 closed turns of a burst: read again once the rest has closed.
    [
      "first",
      {
        at: ago(THIN_RUN_RETRY_MS + 60_000),
        status: "completed",
        turnsScanned: 96,
        trigger: "first_build",
      },
    ],
    [
      "first-fresh",
      {
        at: ago(THIN_RUN_RETRY_MS - 60_000),
        status: "completed",
        turnsScanned: 96,
        trigger: "first_build",
      },
    ],
    // The full reading that follows a first one by seconds must not hide that follow-up.
    [
      "first-full",
      {
        at: ago(THIN_RUN_RETRY_MS + 60_000),
        status: "completed",
        turnsScanned: 98,
        trigger: "full_reading",
      },
    ],
    ["running", { at: ago(5 * 60_000), status: "running", turnsScanned: 0 }],
  ]);
  const due = dueSignalProjects([...latest.keys(), "never"], latest, NOW);
  assert.deepEqual(due.sort(), ["daily-old", "first", "first-full", "never", "thin"]);
  assert.equal(
    effectiveLastRunAt(latest, NOW).get("running")?.getTime(),
    NOW.getTime() - 5 * 60_000,
  );
  assert.equal(dueSignalProjects(["a", "b", "c"], new Map(), NOW, { cap: 2 }).length, 2);
});

test("a thin or first reading repeats only when turns closed after it ran", () => {
  const ago = (ms: number) => new Date(NOW.getTime() - ms);
  const at = ago(THIN_RUN_RETRY_MS + 60_000);
  const latest = new Map([
    ["thin-quiet", { at, status: "completed", turnsScanned: 12, trigger: "scheduled" }],
    ["thin-busy", { at, status: "completed", turnsScanned: 12, trigger: "scheduled" }],
    ["first-quiet", { at, status: "completed", turnsScanned: 96, trigger: "first_build" }],
    ["thin-late", { at, status: "completed", turnsScanned: 12, trigger: "scheduled" }],
    ["thin-unknown", { at, status: "completed", turnsScanned: 12, trigger: "scheduled" }],
  ]);
  // Receipt time of the newest event built into turns.
  const builtThrough = new Map([
    // Nothing arrived since well before the run: nothing can have closed since.
    ["thin-quiet", new Date(at.getTime() - CLOSED_SINCE_SLACK_MS - 60_000)],
    // An event arrived inside the idle window before the run, so its turn closed after it.
    ["thin-busy", new Date(at.getTime() - TURN_IDLE_CLOSE_MS)],
    ["first-quiet", new Date(at.getTime() - 2 * HOUR)],
    // Old runs relayed late: received after the run, whatever their event time.
    ["thin-late", new Date(at.getTime() + 5 * 60_000)],
  ]);
  const due = dueSignalProjects([...latest.keys()], latest, NOW, { builtThrough });
  assert.deepEqual(
    due.sort(),
    ["thin-busy", "thin-late", "thin-unknown"],
    "quiet ones wait for the daily rotation; unknown keeps the retry",
  );
  const tomorrow = new Date(at.getTime() + 25 * HOUR);
  assert.ok(
    dueSignalProjects(["thin-quiet"], latest, tomorrow, { builtThrough }).includes("thin-quiet"),
    "still read daily",
  );
});

test("a live run counts from when it started, so one a crash left behind ages out", () => {
  const started = new Date(NOW.getTime() - 30 * HOUR);
  const latest = new Map([
    ["wedged", { at: started, startedAt: started, status: "running", turnsScanned: 0 }],
    [
      "queued",
      {
        at: new Date(NOW.getTime() - 30 * HOUR),
        startedAt: null,
        status: "queued",
        turnsScanned: 0,
      },
    ],
  ]);
  assert.equal(effectiveLastRunAt(latest, NOW).get("wedged")?.getTime(), started.getTime());
  assert.deepEqual(dueSignalProjects(["wedged", "queued"], latest, NOW).sort(), [
    "queued",
    "wedged",
  ]);
});

test("the window shrinks after a budget overrun and grows back once runs are quick", () => {
  assert.equal(resolveWindowDays(null, 7), 30, "a 7-day limit reads the 30-day default");
  assert.equal(resolveWindowDays(null, 90), 90, "a 90-day limit reads 90");
  const failed = {
    status: "failed",
    error: "time_budget",
    windowDays: 30,
    startedAt: null,
    finishedAt: null,
  };
  assert.equal(resolveWindowDays(failed, 30), 15);
  assert.equal(resolveWindowDays({ ...failed, windowDays: 10 }, 30), 7, "never below a week");
  const quick = {
    status: "completed",
    error: null,
    windowDays: 15,
    startedAt: NOW,
    finishedAt: new Date(NOW.getTime() + 1_000),
    summary: { windowShrunk: true },
  };
  assert.equal(resolveWindowDays(quick, 30, 6 * 60_000), 30);
  const slow = { ...quick, finishedAt: new Date(NOW.getTime() + 5 * 60_000) };
  assert.equal(
    resolveWindowDays(slow, 30, 6 * 60_000),
    15,
    "a run that barely fit keeps its window",
  );
  assert.equal(
    resolveWindowDays({ ...failed, windowDays: 90 }, 7),
    30,
    "a halved window never exceeds the plan's",
  );
});

test("a plan upgrade reads the new window at once instead of climbing to it", () => {
  // A 30-day run on Free, then an upgrade to Pro: that run was never shrunk.
  const onFree = {
    status: "completed",
    error: null,
    windowDays: 30,
    startedAt: NOW,
    finishedAt: new Date(NOW.getTime() + 1_000),
    summary: { version: 1 },
  };
  assert.equal(resolveWindowDays(onFree, 90), 90, "not 60");
  assert.equal(
    resolveWindowDays({ ...onFree, summary: null }, 90),
    90,
    "runs stored before the marker read as unshrunk",
  );
  const slowOnFree = { ...onFree, finishedAt: new Date(NOW.getTime() + 5 * 60_000) };
  assert.equal(
    resolveWindowDays(slowOnFree, 90, 6 * 60_000),
    90,
    "a slow unshrunk run does not pin the old window",
  );
  // Only after an overrun does the window shrink, and only then does it climb.
  const overran = {
    status: "failed",
    error: "time_budget",
    windowDays: 90,
    startedAt: null,
    finishedAt: null,
  };
  assert.equal(resolveWindowDays(overran, 90), 45);
  assert.equal(
    resolveWindowDays(
      { ...onFree, windowDays: 45, summary: { windowShrunk: true } },
      90,
      6 * 60_000,
    ),
    90,
  );
  assert.equal(
    resolveWindowDays(
      { ...slowOnFree, windowDays: 45, summary: { windowShrunk: true } },
      90,
      6 * 60_000,
    ),
    45,
    "a shrunk window that barely fit stays",
  );
  const w = signalWindow(NOW, 30);
  assert.equal((w.end.getTime() - w.start.getTime()) / (24 * HOUR), 30);
  assert.equal((w.start.getTime() - w.scanStart.getTime()) / (24 * HOUR), 30);
});

function sweepDeps(db: Db, now: Date) {
  return {
    listCandidates: (since: Date) => listSweepCandidates(since, db),
    latestRuns: () => latestRunByProject(db),
    listOutgrown: (runIds: readonly string[], at: Date) =>
      listOutgrownReadings(runIds, GROWTH_FACTOR, at, db),
    enqueue: (p: string, trigger: RunTrigger) => enqueueComputeJob(p, trigger, db),
    reapStale: (before: Date, at: Date) => reapAllStaleSignalRuns(before, db, at),
    now: () => now,
  };
}

async function insertRun(db: Db, startedAt: Date): Promise<void> {
  const run = await startSignalRun(
    {
      projectId: PROJECT_ID,
      trigger: "scheduled",
      windowDays: 30,
      windowStart: startedAt,
      windowEnd: startedAt,
      ledgerThrough: null,
    },
    db,
    startedAt,
  );
  assert.ok(run);
}

test("the sweep reaps a run a crashed job left running, and the project is due again", async () => {
  const { client, db } = await setupDb();
  await seedLedger(
    client,
    db,
    times(60, () => fresh().search(["a"]).invoke("a")),
  );
  await insertRun(db, new Date(NOW.getTime() - 26 * HOUR));

  const result = await sweepTraceSignals(sweepDeps(db, NOW));

  const runs = await client.query<{ status: string; error: string | null }>(
    `select status, error from trace_signal_runs`,
  );
  assert.deepEqual(runs.rows, [{ status: "failed", error: "stale" }]);
  assert.equal(result.runsEnqueued, 1, "the project is back in the rotation");
});

test("a fresh running run still blocks the sweep and is not reaped", async () => {
  const { client, db } = await setupDb();
  await seedLedger(
    client,
    db,
    times(60, () => fresh().search(["a"]).invoke("a")),
  );
  await insertRun(db, new Date(NOW.getTime() - 5 * 60_000));

  const result = await sweepTraceSignals(sweepDeps(db, NOW));

  const runs = await client.query<{ status: string }>(`select status from trace_signal_runs`);
  assert.deepEqual(runs.rows, [{ status: "running" }]);
  assert.equal(result.runsEnqueued, 0);
});

test("reaping is bounded and leaves finished runs alone", async () => {
  const { client, db } = await setupDb();
  await insertRun(db, new Date(NOW.getTime() - 26 * HOUR));
  await client.exec(`update trace_signal_runs set status = 'completed'`);
  await insertRun(db, new Date(NOW.getTime() - 20 * 60_000));

  assert.equal(
    await reapAllStaleSignalRuns(new Date(NOW.getTime() - 15 * 60_000), db, NOW, 0),
    0,
    "limit 0 reaps nothing",
  );
  assert.equal(await reapAllStaleSignalRuns(new Date(NOW.getTime() - 15 * 60_000), db, NOW), 1);
  const runs = await client.query<{ status: string }>(
    `select status from trace_signal_runs order by created_at`,
  );
  assert.deepEqual(
    runs.rows.map((r) => r.status),
    ["completed", "failed"],
  );
});

test("the sweep enqueues due projects once, and not again after a full run", async () => {
  const { client, db } = await setupDb();
  await seedLedger(
    client,
    db,
    times(60, () => fresh().search(["a"]).invoke("a")),
  );

  const first = await sweepTraceSignals(sweepDeps(db, NOW));
  assert.deepEqual(first, { projectsScanned: 1, runsEnqueued: 1, skipped: false });
  const again = await sweepTraceSignals(sweepDeps(db, NOW));
  assert.equal(again.runsEnqueued, 0, "the queued job coalesces");

  await client.exec(`delete from jobs`);
  await computeProjectTraceSignals(PROJECT_ID, { trigger: "scheduled" }, jobDeps(db, NOW));
  assert.equal((await sweepTraceSignals(sweepDeps(db, NOW))).runsEnqueued, 0, "ran today");
  const tomorrow = new Date(NOW.getTime() + 25 * HOUR);
  assert.equal((await sweepTraceSignals(sweepDeps(db, tomorrow))).runsEnqueued, 1);
  assert.ok(MAX_SIGNAL_RUNS_PER_TICK >= 1);
});

test("sweep candidates carry when their latest closed turn ended", async () => {
  const { client, db } = await setupDb();
  await seedLedger(
    client,
    db,
    times(3, () => fresh().search(["a"]).invoke("a")),
  );
  const candidates = await listSweepCandidates(new Date(0), db);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.projectId, PROJECT_ID);
  const { rows } = await client.query<{ ms: number | string }>(
    `select (extract(epoch from max(ended_at)) * 1000)::bigint as ms from trace_turns where status = 'closed'`,
  );
  assert.equal(candidates[0]?.lastTurnEndedAt.getTime(), Number(rows[0]?.ms));
  const { rows: built } = await client.query<{ ms: number | string }>(
    `select (extract(epoch from trace_turns_built_through) * 1000)::bigint as ms from projects where id = $1`,
    [PROJECT_ID],
  );
  assert.equal(candidates[0]?.builtThrough.getTime(), Number(built[0]?.ms));
  assert.deepEqual(
    await listSweepCandidates(new Date(Date.now() + 365 * 24 * HOUR), db),
    [],
    "too old to be a candidate",
  );
});

/** Closed turns of one ended-at spread, written straight to the ledger: the sweep only counts them. */
async function addClosedTurns(client: PGlite, n: number, from: Date, to: Date): Promise<void> {
  await client.query(
    `insert into trace_turns (project_id, session_id, turn_key, turn_source, lane, status, ended_by, started_at, ended_at, last_received_at)
     select $1, 's' || k || $3, 'otlp:' || k || $3, 'otlp', 'otlp', 'closed', 'idle', at, at, at
     from (select k, $3::timestamptz + ($4::timestamptz - $3::timestamptz) * k / $2::int as at
           from generate_series(0, $2::int - 1) k) t`,
    [PROJECT_ID, n, from.toISOString(), to.toISOString()],
  );
  await client.query(`update projects set trace_turns_built_through = $2 where id = $1`, [
    PROJECT_ID,
    to.toISOString(),
  ]);
}

async function addCompletedRun(
  client: PGlite,
  run: { at: Date; trigger: RunTrigger; turns: number; days: number; inWindow?: number },
): Promise<void> {
  await client.query(
    `insert into trace_signal_runs (project_id, trigger, status, window_days, window_start, window_end, turns_scanned, started_at, finished_at, created_at, summary)
     values ($1, $2, 'completed', $3, $4::timestamptz - make_interval(days => $3), $4, $5, $4, $4, $4, $6)`,
    [
      PROJECT_ID,
      run.trigger,
      run.days,
      run.at.toISOString(),
      run.turns,
      JSON.stringify(run.inWindow === undefined ? {} : { turnsInWindow: run.inWindow }),
    ],
  );
}

test("a new project that keeps growing is read again the same day, a few times at most", async () => {
  const { client, db } = await setupDb();
  // A first burst: an early and a full reading, twice within four minutes, then thousands of runs.
  const t0 = new Date("2026-09-01T01:50:00Z");
  const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
  await addClosedTurns(client, 55, t0, at(10));
  await addCompletedRun(client, { at: at(6), trigger: "scheduled", turns: 33, days: 7 });
  await addCompletedRun(client, { at: at(6.1), trigger: "full_reading", turns: 42, days: 90 });
  await addCompletedRun(client, { at: at(10), trigger: "first_build", turns: 53, days: 7 });
  await addCompletedRun(client, { at: at(10.1), trigger: "full_reading", turns: 55, days: 90 });

  // A tick each five minutes for 24 hours, 24 new runs a minute; a queued reading completes at once.
  const reads: { minute: number; turns: number }[] = [];
  for (let minute = 15; minute <= 10 + 24 * 60; minute += 5) {
    const now = at(minute);
    await addClosedTurns(client, 120, at(minute - 5), now);
    const { runsEnqueued } = await sweepTraceSignals(sweepDeps(db, now));
    if (runsEnqueued === 0) continue;
    await client.exec(`delete from jobs`);
    const turns = 55 + 24 * (minute - 10);
    await addCompletedRun(client, { at: now, trigger: "scheduled", turns, days: 90 });
    reads.push({ minute: minute - 10, turns });
  }
  const gap = GROWTH_READ_GAP_MS / 60_000;
  assert.ok(reads[0] && reads[0].minute <= 40, "the burst is read in full once it closed");
  assert.deepEqual(
    reads.slice(1).map((r, i) => r.minute - (reads[i]?.minute ?? 0) >= gap),
    reads.slice(1).map(() => true),
    "never sooner than the gap",
  );
  assert.ok(reads.length >= 3 && reads.length <= 1 + 24 / (gap / 60), `${reads.length} readings`);
  const last = reads.at(-1);
  assert.ok(last && last.turns * 2 >= 55 + 24 * 60 * 12, "the last reading covers a large part");
});

test("growth asks for a reading only when the window holds twice the turns the last one held", async () => {
  const { client, db } = await setupDb();
  const now = NOW;
  const ran = new Date(now.getTime() - GROWTH_READ_GAP_MS);
  const day = 24 * HOUR;
  await addClosedTurns(client, 300, new Date(now.getTime() - 20 * day), now);
  const due = async (run: { turns: number; days: number; inWindow?: number; at?: Date }) => {
    await client.exec(`delete from trace_signal_runs; delete from jobs`);
    await addCompletedRun(client, { at: ran, trigger: "scheduled", ...run });
    return (await sweepTraceSignals(sweepDeps(db, now))).runsEnqueued === 1;
  };
  assert.equal(await due({ turns: 150, days: 90 }), true, "half the window's turns");
  assert.equal(await due({ turns: 151, days: 90 }), false, "more than half");
  assert.equal(await due({ turns: 100, days: 7 }), false, "counted over the run's own window");
  assert.equal(
    await due({ turns: 60, days: 90, inWindow: 290 }),
    false,
    "turns a reading leaves out on purpose are not growth",
  );
  assert.equal(
    await due({ turns: 60, days: 90, at: new Date(ran.getTime() + 60_000) }),
    false,
    "before the gap",
  );
  await client.query(`update projects set trace_turns_built_through = $1`, [
    new Date(ran.getTime() - day).toISOString(),
  ]);
  assert.equal(await due({ turns: 60, days: 90 }), false, "nothing closed since: a quiet project");
});

test("the growth count runs a few minutes an hour, and never for a run another rule decides", () => {
  const run = { id: "r", status: "completed", turnsScanned: 100, trigger: "scheduled" };
  const aged = (ms: number, over = {}) =>
    growthChecks(
      ["p"],
      new Map([["p", { ...run, at: new Date(NOW.getTime() - ms), ...over }]]),
      NOW,
    ).length;
  let checks = 0;
  for (let minute = 0; minute < 24 * 60; minute += 1) checks += aged(minute * 60_000);
  assert.ok(checks <= 200, `${checks} of 1,440 ticks count`);
  assert.equal(aged(GROWTH_READ_GAP_MS), 1);
  assert.equal(aged(GROWTH_READ_GAP_MS + GROWTH_CHECK_EVERY_MS), 1);
  assert.equal(aged(GROWTH_READ_GAP_MS, { turnsScanned: 49 }), 0, "a thin run has its own rule");
  assert.equal(aged(GROWTH_READ_GAP_MS, { trigger: "full_reading" }), 0, "so has a first reading");
  assert.equal(aged(GROWTH_READ_GAP_MS, { status: "failed" }), 0);
});
