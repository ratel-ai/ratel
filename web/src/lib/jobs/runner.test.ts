import assert from "node:assert/strict";
import { test } from "node:test";
import { JOB_BUDGET_MS, JOB_TIER, jobBudgetMs, jobTier } from "@/lib/jobs/policy";
import { currentProjectWrites } from "@/lib/platform/db/project-writes";
import type { BackgroundObservabilityDeps } from "./observability";
import {
  drainJobs,
  type JobHandler,
  type JobRecord,
  type JobStore,
  jobFinishedLines,
  jobLateResultLine,
} from "./runner";

function job(over: Partial<JobRecord> = {}): JobRecord {
  return {
    id: "j1",
    projectId: "p",
    kind: "match_quality_run",
    status: "running",
    payload: null,
    ...over,
  };
}

/** A fake store backed by an in-memory queue, recording done/error calls. */
function fakeStore(queue: JobRecord[]) {
  const done: Array<{ id: string; result: unknown }> = [];
  const errors: Array<{ id: string; error: string }> = [];
  const store: JobStore = {
    claimNextQueued: async () => queue.shift() ?? null,
    markDone: async (id, result) => {
      done.push({ id, result });
      return true;
    },
    markError: async (id, error) => {
      errors.push({ id, error });
      return true;
    },
  };
  return { store, done, errors };
}

const noopHandlers: Partial<Record<string, JobHandler>> = {
  match_quality_run: async () => null,
  fold_intent_graph: async () => null,
};

function observability(overrides: Partial<BackgroundObservabilityDeps> = {}) {
  const events: Array<{
    event: string;
    context: Record<string, unknown>;
    properties: Record<string, unknown>;
  }> = [];
  const captured: Array<{
    error: unknown;
    distinctId: string;
    properties: Record<string, unknown>;
  }> = [];
  const deps: BackgroundObservabilityDeps = {
    trackServerEvent: async (event, context, properties) => {
      events.push({ event, context, properties: properties ?? {} });
    },
    reportServerException: (error, distinctId, properties) => {
      captured.push({ error, distinctId, properties });
    },
    now: Date.now,
    logError: () => {},
    ...overrides,
  };
  return { deps, events, captured };
}

test("drains all queued jobs, marking each done with its handler's result", async () => {
  const { store, done } = fakeStore([
    job({ id: "a", kind: "match_quality_run" }),
    job({ id: "b", kind: "fold_intent_graph" }),
  ]);
  const res = await drainJobs(store, {
    match_quality_run: async () => ({ proposalsCreated: 3 }),
    fold_intent_graph: async () => ({ eventsFolded: 12 }),
  });
  assert.deepEqual(res, { done: 2, failed: 0 });
  assert.deepEqual(done, [
    { id: "a", result: { proposalsCreated: 3 } },
    { id: "b", result: { eventsFolded: 12 } },
  ]);
});

test("completed jobs emit duration per project", async () => {
  const { store } = fakeStore([
    job({ id: "a", projectId: "project-1" }),
    job({ id: "b", projectId: "project-1" }),
  ]);
  const times = [100, 125, 200, 240];
  const observed = observability({ now: () => times.shift() ?? 240 });

  await drainJobs(store, noopHandlers, { observability: observed.deps });

  assert.deepEqual(observed.events, [
    {
      event: "job_completed",
      context: { projectId: "project-1" },
      properties: { kind: "match_quality_run", job_id: "a", duration_ms: 25 },
    },
    {
      event: "job_completed",
      context: { projectId: "project-1" },
      properties: { kind: "match_quality_run", job_id: "b", duration_ms: 40 },
    },
  ]);
});

test("a throwing handler marks that job error and the drain continues", async () => {
  const { store, done, errors } = fakeStore([job({ id: "a" }), job({ id: "b" })]);
  let calls = 0;
  const res = await drainJobs(
    store,
    {
      match_quality_run: async () => {
        calls++;
        if (calls === 1) throw new Error("boom");
        return { ok: true };
      },
    },
    { observability: observability().deps },
  );
  assert.equal(res.done, 1);
  assert.equal(res.failed, 1);
  assert.equal(errors[0].error, "boom");
  assert.equal(done[0].id, "b");
});

test("a throwing job logs, captures through the telemetry port, and emits a timed failure event", async () => {
  const thrown = new Error("boom");
  const { store, errors } = fakeStore([job({ id: "failed-job", projectId: "project-1" })]);
  const logs: unknown[][] = [];
  const times = [100, 132];
  const observed = observability({
    now: () => times.shift() ?? 132,
    logError: (...args) => logs.push(args),
  });

  const result = await drainJobs(
    store,
    {
      match_quality_run: async () => {
        throw thrown;
      },
    },
    { observability: observed.deps },
  );

  assert.deepEqual(result, { done: 0, failed: 1 });
  assert.equal(errors[0].error, "boom");
  const properties = {
    kind: "match_quality_run",
    project_id: "project-1",
    job_id: "failed-job",
    duration_ms: 32,
  };
  assert.deepEqual(logs, [["job_failed", thrown, properties]]);
  assert.deepEqual(observed.captured, [
    { error: thrown, distinctId: "project:project-1", properties },
  ]);
  assert.deepEqual(observed.events, [
    {
      event: "job_failed",
      context: { projectId: "project-1" },
      properties: { kind: "match_quality_run", job_id: "failed-job", duration_ms: 32 },
    },
  ]);
});

test("it reports each finished job, done or failed, as the job finishes", async () => {
  const seen: string[] = [];
  const { store } = fakeStore([
    job({ id: "a" }),
    job({ id: "b", kind: "fold_intent_graph" }),
    job({ id: "c" }),
  ]);
  const handlers: Record<string, JobHandler> = {
    match_quality_run: async (j) => {
      seen.push(`run ${j.id}`);
    },
    fold_intent_graph: async (j) => {
      seen.push(`run ${j.id}`);
      throw new Error("boom");
    },
  };
  await drainJobs(store, handlers, {
    observer: undefined,
    observability: observability().deps,
    onJobFinished: () => seen.push("finished"),
  });
  assert.deepEqual(seen, ["run a", "finished", "run b", "finished", "run c", "finished"]);
});

test("stops cleanly when the queue is empty", async () => {
  const { store } = fakeStore([]);
  const res = await drainJobs(store, noopHandlers);
  assert.deepEqual(res, { done: 0, failed: 0 });
});

test("an unknown job kind is marked error, never thrown out of the drain", async () => {
  const { store, errors } = fakeStore([job({ kind: "bogus" })]);
  const res = await drainJobs(store, noopHandlers, { observability: observability().deps });
  assert.equal(res.failed, 1);
  assert.match(errors[0].error, /no handler/);
});

test("respects the max-iterations safety cap against a runaway queue", async () => {
  const store: JobStore = {
    claimNextQueued: async () => job(), // endless supply
    markDone: async () => true,
    markError: async () => true,
  };
  const res = await drainJobs(store, noopHandlers, { max: 5 });
  assert.equal(res.done, 5);
});

test("null handler result is stored as null (not undefined)", async () => {
  const { store, done } = fakeStore([job({ id: "a" })]);
  await drainJobs(store, { match_quality_run: async () => undefined });
  assert.equal(done[0].result, null);
});

test("a job a handler queues mid-drain waits for the next drain instead of looping in this one", async () => {
  // A queue with a clock: rows carry the instant they were queued, and the claim honours the bound.
  let clock = 0;
  const queue: Array<JobRecord & { queuedAt: number }> = [
    { ...job({ id: "j0", kind: "explore_tool_usage" }), queuedAt: clock++ },
  ];
  const store: JobStore = {
    claimNextQueued: async (_projectId, createdBefore) => {
      const at = queue.findIndex(
        (row) => createdBefore === undefined || row.queuedAt <= createdBefore.getTime(),
      );
      return at === -1 ? null : queue.splice(at, 1)[0];
    },
    markDone: async () => true,
    markError: async () => true,
    queueClock: async () => new Date(clock++),
  };
  let calls = 0;
  // Every run meets a live run and queues itself again, like the explorer and crafter do.
  const requeueing: Partial<Record<string, JobHandler>> = {
    explore_tool_usage: async () => {
      calls++;
      queue.push({ ...job({ id: `j${calls}`, kind: "explore_tool_usage" }), queuedAt: clock++ });
      return { outcome: "busy" };
    },
  };

  assert.deepEqual(await drainJobs(store, requeueing), { done: 1, failed: 0 });
  assert.equal(calls, 1, "one handler run per drain");
  assert.equal(queue.length, 1, "the re-queued job is still waiting");

  assert.deepEqual(await drainJobs(store, requeueing), { done: 1, failed: 0 });
  assert.equal(calls, 2, "the next drain picks it up");
});

test("a store without a queue clock drains without a bound", async () => {
  const seen: Array<Date | undefined> = [];
  const store: JobStore = {
    claimNextQueued: async (_projectId, createdBefore) => {
      seen.push(createdBefore);
      return null;
    },
    markDone: async () => true,
    markError: async () => true,
  };
  await drainJobs(store, noopHandlers);
  assert.deepEqual(seen, [undefined]);
});

test("a cross-project drain tells the store which projects it just served; a project drain does not", async () => {
  const queue = [
    job({ id: "a1", projectId: "A" }),
    job({ id: "b1", projectId: "B" }),
    job({ id: "a2", projectId: "A" }),
  ];
  const seen: Array<readonly string[] | undefined> = [];
  const store: JobStore = {
    claimNextQueued: async (_projectId, _createdBefore, options) => {
      seen.push(options?.avoidProjects ? [...options.avoidProjects] : undefined);
      return queue.shift() ?? null;
    },
    markDone: async () => true,
    markError: async () => true,
  };
  await drainJobs(store, noopHandlers);
  assert.deepEqual(seen, [[], ["A"], ["A", "B"], ["B", "A"]], "most recently served last");

  const scoped: Array<unknown> = [];
  const one: JobStore = {
    claimNextQueued: async (_projectId, _createdBefore, options) => {
      scoped.push(options);
      return null;
    },
    markDone: async () => true,
    markError: async () => true,
  };
  await drainJobs(one, noopHandlers, { projectId: "A" });
  assert.deepEqual(scoped, [undefined]);
});

test("each finished job is one line with its project, kind, run time and queue wait, and a slow one warns", () => {
  const finished = { id: "a", projectId: "p1", kind: "build_trace_turns" };
  assert.deepEqual(jobFinishedLines(finished, "done", 1_200, 4_000), [
    {
      level: "info",
      msg: "job_finished",
      fields: {
        project_id: "p1",
        kind: "build_trace_turns",
        job_id: "a",
        outcome: "done",
        duration_ms: 1_200,
        wait_ms: 4_000,
      },
    },
  ]);
  const slow = jobFinishedLines(finished, "error", 61_000, null);
  assert.equal(slow.length, 2);
  assert.deepEqual(slow[1], {
    level: "warn",
    msg: "job_over_budget",
    fields: {
      project_id: "p1",
      kind: "build_trace_turns",
      job_id: "a",
      outcome: "error",
      duration_ms: 61_000,
      wait_ms: null,
      budget_ms: 60_000,
    },
  });
});

test("a reaped job finishing late does not emit completion or increment done", async () => {
  const { store } = fakeStore([job({ id: "late-success" })]);
  store.markDone = async () => false;

  const observed = observability();
  const result = await drainJobs(
    store,
    { match_quality_run: async () => ({ ok: true }) },
    { observability: observed.deps },
  );

  assert.deepEqual(result, { done: 0, failed: 0 });
  assert.deepEqual(observed.events, []);
});

test("a reaped job failing late does not emit failure or increment failed", async () => {
  const { store } = fakeStore([job({ id: "late-failure" })]);
  store.markError = async () => false;

  const observed = observability();
  const result = await drainJobs(
    store,
    {
      match_quality_run: async () => {
        throw new Error("late failure");
      },
    },
    { observability: observed.deps },
  );

  assert.deepEqual(result, { done: 0, failed: 0 });
  assert.deepEqual(observed.events, []);
  assert.deepEqual(observed.captured, []);
});

test("a late result the store refuses is one warn line with its project, kind, run time and attempted outcome", () => {
  const late = { id: "a", projectId: "p1", kind: "build_trace_turns" };
  assert.deepEqual(jobLateResultLine(late, "done", 1_200), {
    level: "warn",
    msg: "job_late_result_ignored",
    fields: {
      project_id: "p1",
      kind: "build_trace_turns",
      job_id: "a",
      outcome: "done",
      duration_ms: 1_200,
    },
  });
  assert.equal(jobLateResultLine(late, "error", 0).fields.outcome, "error");
});

test("an observer failure after completion cannot turn a completed job into a failure", async () => {
  const { store, done, errors } = fakeStore([job({ id: "completed" })]);
  const observer = {
    ...observability().deps,
    trackServerEvent: async () => {
      throw new Error("telemetry unavailable");
    },
  };

  const result = await drainJobs(
    store,
    { match_quality_run: async () => ({ ok: true }) },
    { observability: observer },
  );

  assert.deepEqual(result, { done: 1, failed: 0 });
  assert.deepEqual(done, [{ id: "completed", result: { ok: true } }]);
  assert.deepEqual(errors, []);
});

test("every kind has a tier and a budget, and an unknown kind waits with the sweeps", () => {
  assert.deepEqual(Object.keys(JOB_TIER).sort(), Object.keys(JOB_BUDGET_MS).sort());
  assert.equal(jobTier("simulate_fix_eval"), 0);
  assert.equal(jobTier("build_trace_turns"), 1);
  assert.equal(jobTier("craft_tools"), 2);
  assert.equal(jobTier("a_kind_from_a_newer_deploy"), 2);
  assert.equal(jobBudgetMs("a_kind_from_a_newer_deploy"), 5 * 60_000);
  for (const budget of Object.values(JOB_BUDGET_MS)) assert.ok(budget > 0);
});

test("each job runs as writes for its own project, so its transactions take the project row first", async () => {
  const { store } = fakeStore([
    job({ id: "a", projectId: "p1" }),
    job({ id: "b", projectId: "p2" }),
  ]);
  const seen: Array<string | undefined> = [];
  await drainJobs(store, {
    match_quality_run: async () => {
      seen.push(currentProjectWrites());
      return null;
    },
  });
  assert.deepEqual(seen, ["p1", "p2"]);
  assert.equal(currentProjectWrites(), undefined);
});
