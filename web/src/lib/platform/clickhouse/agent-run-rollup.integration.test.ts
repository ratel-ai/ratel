import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import {
  agentRunCoverage,
  buildAgentRunDay,
  buildOldAgentRunDays,
  buildQueuedAgentRuns,
  deleteAgentRunRollup,
  markAgentRunsReceivedBefore,
  pruneAgentRunRollup,
  type RollupCursor,
  recordAgentRunCoverage,
} from "./agent-run-rollup";
import { CLICKHOUSE_SKIP, createTestClickHouse, type TestClickHouse } from "./test-support";

/**
 * The agent run rollup (ADR-0029): each write to `spans` marks its trace-day, the build replaces
 * the marks with the runs of the trace's agent spans, the build of old days, the retention and the
 * delete of a project. Against `TEST_CLICKHOUSE_URL`; without it, nothing runs here.
 */

const P = "11111111-1111-4111-8111-111111111111";
const HELD = "22222222-2222-4222-8222-222222222222";
const D1 = "2026-12-01";
const D2 = "2026-12-02";

type SpanRow = Record<string, unknown>;
type Fragment = {
  agent: string;
  first_at: string;
  last_at: string;
  ended_at: string;
  failed: number;
  root_workflow: number;
  cost: number | null;
  callers: string[];
  invoke_callers: string[];
  invoke_counts: number[];
};
type RollupRow = { day: string; trace_id: string; stale: number; runs: Fragment[] };

const skip = CLICKHOUSE_SKIP;
let ch: TestClickHouse;
let version = 1;

before(async () => {
  if (skip) return;
  ch = await createTestClickHouse();
});

after(async () => {
  if (skip) return;
  await ch.drop();
});

beforeEach(async () => {
  if (skip) return;
  for (const table of ["spans", "agent_run_rollup", "agent_run_marks", "agent_run_rollup_queue"]) {
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  }
  await ch.client.command({ query: "TRUNCATE TABLE agent_run_rollup_coverage" });
});

test("each write to spans marks its trace-days; the build replaces the marks with the runs", {
  skip,
}, async () => {
  await insertSpans([
    span("t1", "a1", `${D1} 10:05:00`, { agent_key: "planner", operation_name: "invoke_agent" }),
    span("t1", "a2", `${D1} 10:20:00`, { agent_key: "planner", cost_usd: "0.25", status_code: 2 }),
    span("t1", "a3", `${D1} 11:01:00`, { agent_key: "planner", cost_usd: "0.5" }),
    span("t1", "b1", `${D1} 10:30:00`, {
      agent_key: "writer",
      caller_agent_key: "planner",
      operation_name: "invoke_agent",
    }),
    span("t1", "b2", `${D1} 10:31:00`, {
      agent_key: "writer",
      caller_agent_key: "planner",
      attributes: { "error.type": "timeout" },
    }),
    span("t1", "n1", `${D1} 10:32:00`, {}),
    span("t2", "n2", `${D1} 12:00:00`, {}),
  ]);
  assert.deepEqual(
    (await rollup()).map(({ trace_id, stale, runs }) => ({ trace_id, stale, runs: runs.length })),
    [
      { trace_id: "t1", stale: 1, runs: 0 },
      { trace_id: "t2", stale: 1, runs: 0 },
    ],
  );

  const cursor = memoryCursor();
  const built = await buildQueuedAgentRuns(ch.client, cursor, { lagMs: 0 });
  assert.equal(built.traceDays, 2);
  assert.ok((await cursor.read()) !== null);
  // t2 has no agent span: its mark goes and no row stays.
  assert.deepEqual(await rollup(), [
    {
      day: D1,
      trace_id: "t1",
      stale: 0,
      runs: [
        fragment("planner", D1, ["10:05:00", "11:01:00", "11:01:01"], { failed: 1, cost: 0.75 }),
        fragment("writer", D1, ["10:30:00", "10:31:00", "10:31:01"], {
          failed: 1,
          callers: ["planner"],
          invoke_callers: ["planner"],
          invoke_counts: [1],
        }),
      ],
    },
  ]);

  // Nothing new: the next build reads an empty queue and writes nothing.
  assert.equal((await buildQueuedAgentRuns(ch.client, cursor, { lagMs: 0 })).traceDays, 0);
});

test("a mark younger than the build lag stays until a later build", { skip }, async () => {
  await insertSpans([span("t1", "a1", `${D1} 10:05:00`, { agent_key: "planner" })]);
  const cursor = memoryCursor();
  assert.equal((await buildQueuedAgentRuns(ch.client, cursor, { lagMs: 3_600_000 })).traceDays, 0);
  assert.deepEqual(
    (await rollup()).map((row) => row.stale),
    [1],
  );
  assert.equal((await buildQueuedAgentRuns(ch.client, cursor, { lagMs: 0 })).traceDays, 1);
  assert.deepEqual(
    (await rollup()).map((row) => row.stale),
    [0],
  );
});

test("a new version, a moved span and a deleted span reach the rollup at the next build", {
  skip,
}, async () => {
  const cursor = memoryCursor();
  await insertSpans([
    span("t1", "a1", `${D1} 10:05:00`, { agent_key: "planner", cost_usd: "0.1" }),
    span("t1", "a2", `${D1} 10:06:00`, { agent_key: "planner" }),
    span("t3", "c1", `${D1} 13:00:00`, { agent_key: "critic" }),
  ]);
  await buildQueuedAgentRuns(ch.client, cursor, { lagMs: 0 });

  await insertSpans([
    // A new version: another cost and an error.
    span("t1", "a1", `${D1} 10:05:00`, {
      agent_key: "planner",
      cost_usd: "0.4",
      status_code: 2,
    }),
    // a2 moved to the next day: its old key is deleted, its new key written.
    span("t1", "a2", `${D1} 10:06:00`, { agent_key: "planner", is_deleted: 1 }),
    span("t1", "a2", `${D2} 09:00:00`, { agent_key: "planner" }),
    // t3 is gone.
    span("t3", "c1", `${D1} 13:00:00`, { agent_key: "critic", is_deleted: 1 }),
  ]);
  assert.deepEqual(
    (await rollup()).map(({ day, trace_id, stale }) => `${day} ${trace_id} ${stale}`),
    [`${D1} t1 1`, `${D1} t3 1`, `${D2} t1 1`],
  );
  await buildQueuedAgentRuns(ch.client, cursor, { lagMs: 0 });
  assert.deepEqual(await rollup(), [
    {
      day: D1,
      trace_id: "t1",
      stale: 0,
      runs: [
        fragment("planner", D1, ["10:05:00", "10:05:00", "10:05:01"], { failed: 1, cost: 0.4 }),
      ],
    },
    {
      day: D2,
      trace_id: "t1",
      stale: 0,
      runs: [fragment("planner", D2, ["09:00:00", "09:00:00", "09:00:01"], {})],
    },
  ]);
});

test("the build of a day writes its trace-days with agent spans; the coverage is the earliest", {
  skip,
}, async () => {
  await insertSpans([
    span("t1", "a1", `${D1} 10:05:00`, { agent_key: "planner" }),
    span("t2", "n1", `${D1} 11:00:00`, {}),
    span("t4", "a4", `${D2} 08:00:00`, { agent_key: "writer" }),
  ]);
  assert.equal(await agentRunCoverage(ch.client), null);
  assert.equal(await buildAgentRunDay(ch.client, D2, { lagMs: 0 }), 1);
  await recordAgentRunCoverage(ch.client, new Date(`${D2}T00:00:00Z`));
  assert.equal(await buildAgentRunDay(ch.client, D1, { lagMs: 0 }), 1);
  await recordAgentRunCoverage(ch.client, new Date(`${D1}T00:00:00Z`));
  assert.deepEqual(
    (await rollup()).map(({ day, trace_id, stale }) => `${day} ${trace_id} ${stale}`),
    // t2 has no agent span: its mark stays until the queue's build.
    [`${D1} t1 0`, `${D1} t2 1`, `${D2} t4 0`],
  );
  assert.equal((await agentRunCoverage(ch.client))?.toISOString(), `${D1}T00:00:00.000Z`);
  // One project only.
  assert.equal(await buildAgentRunDay(ch.client, D1, { lagMs: 0, projectId: HELD }), 0);
});

test("the build of old days goes from the newest day to the oldest, then covers all time; it resumes", {
  skip,
}, async () => {
  await insertSpans([
    span("t1", "a1", `${D1} 10:05:00`, { agent_key: "planner" }),
    span("t4", "a4", `${D2} 08:00:00`, { agent_key: "writer" }),
  ]);
  const days: string[] = [];
  const first = await buildOldAgentRunDays(ch.client, {
    lagMs: 0,
    onDay: (day, traceDays) => days.push(`${day}:${traceDays}`),
  });
  assert.deepEqual(days, [`${D2}:1`, `${D1}:1`]);
  assert.deepEqual(first, { days: 2, traceDays: 2, coveredSince: new Date(0) });
  assert.equal((await agentRunCoverage(ch.client))?.getTime(), 0);
  assert.deepEqual(
    (await rollup()).map(({ day, trace_id, stale }) => `${day} ${trace_id} ${stale}`),
    [`${D1} t1 0`, `${D2} t4 0`],
  );
  // Done: a second run builds nothing.
  assert.deepEqual(await buildOldAgentRunDays(ch.client, { lagMs: 0 }), {
    days: 0,
    traceDays: 0,
    coveredSince: new Date(0),
  });
});

test("a stopped build of old days resumes below its coverage", { skip }, async () => {
  await insertSpans([
    span("t1", "a1", `${D1} 10:05:00`, { agent_key: "planner" }),
    span("t4", "a4", `${D2} 08:00:00`, { agent_key: "writer" }),
  ]);
  await recordAgentRunCoverage(ch.client, new Date(`${D2}T00:00:00Z`));
  const days: string[] = [];
  await buildOldAgentRunDays(ch.client, { lagMs: 0, onDay: (day) => days.push(day) });
  assert.deepEqual(days, [D1]);
});

test("the retention marks the trace-days of an expired agent span, outside held projects", {
  skip,
}, async () => {
  const cursor = memoryCursor();
  await insertSpans([
    span("t1", "a1", `${D1} 10:05:00`, { agent_key: "planner", received_at: `${D1} 10:05:00` }),
    span("t1", "a2", `${D1} 10:06:00`, { agent_key: "planner", received_at: `${D2} 10:00:00` }),
    span("t5", "e1", `${D1} 10:05:00`, {
      agent_key: "planner",
      received_at: `${D1} 10:05:00`,
      project_id: HELD,
    }),
    span("t6", "f1", `${D2} 10:05:00`, { agent_key: "writer", received_at: `${D2} 10:05:00` }),
  ]);
  await buildQueuedAgentRuns(ch.client, cursor, { lagMs: 0 });
  const cutoff = `${D2} 00:00:00`;
  await ch.client.command({
    query: `DELETE FROM spans WHERE received_at < {cutoff:DateTime64(6, 'UTC')} AND project_id NOT IN {held:Array(String)}`,
    query_params: { cutoff, held: [HELD] },
  });
  await markAgentRunsReceivedBefore(ch.client, cutoff, [HELD]);
  assert.deepEqual(
    (await rollup()).map(({ trace_id, stale }) => `${trace_id} ${stale}`),
    ["t1 1", "t6 0"],
  );
  assert.deepEqual(
    (await rollup(HELD)).map(({ trace_id, stale }) => `${trace_id} ${stale}`),
    ["t5 0"],
  );
  await buildQueuedAgentRuns(ch.client, cursor, { lagMs: 0 });
  const t1 = (await rollup()).find((row) => row.trace_id === "t1");
  assert.deepEqual(
    t1?.runs.map((run) => run.first_at),
    [`${D1} 10:06:00.000000`],
  );
});

test("the prune drops the marks older than their build and the builds with no runs; reads see the same", {
  skip,
}, async () => {
  const cursor = memoryCursor();
  await insertSpans([
    span("t1", "a1", `${D1} 10:05:00`, { agent_key: "planner" }),
    span("t2", "n1", `${D1} 11:00:00`, {}),
    span("t7", "a7", `${D2} 10:00:00`, { agent_key: "writer" }),
  ]);
  await buildQueuedAgentRuns(ch.client, cursor, { lagMs: 0 });
  // t7 is written again after its build: its mark is newer and stays.
  await insertSpans([span("t7", "a7", `${D2} 10:00:00`, { agent_key: "writer", cost_usd: "1" })]);
  const before = await rollup();
  await pruneAgentRunRollup(ch.client, { wait: true });
  assert.deepEqual(await rollup(), before);
  assert.deepEqual(await tableRows("agent_run_marks"), [`${D2} t7`]);
  // t2 (no agent span) has no build left; t1 keeps its build, t7 its old one.
  assert.deepEqual(await tableRows("agent_run_rollup"), [`${D1} t1`, `${D2} t7`]);
});

test("the prune deletes thousands of rows in one run, in batches", { skip }, async () => {
  await ch.client.command({
    query: `INSERT INTO spans (project_id, trace_id, span_id, id, started_at, ended_at, received_at, agent_key, version)
      SELECT {projectId:String}, concat('trace-', toString(number)), 's', toString(number),
        toDateTime64('${D1} 10:00:00', 6, 'UTC'), toDateTime64('${D1} 10:00:01', 6, 'UTC'),
        toDateTime64('${D1} 10:00:00', 6, 'UTC'), 'planner', 1
      FROM numbers(2500)`,
    query_params: { projectId: P },
  });
  await buildQueuedAgentRuns(ch.client, memoryCursor(), { lagMs: 0 });
  assert.deepEqual(await pruneAgentRunRollup(ch.client, { wait: true }), {
    marks: 2500,
    builds: 0,
  });
  assert.deepEqual(await tableRows("agent_run_marks"), []);
  assert.equal((await rollup()).length, 2500);
  // A run that hits its limit leaves the rest to the next one.
  assert.deepEqual(await pruneAgentRunRollup(ch.client, { wait: true, limit: 10 }), {
    marks: 0,
    builds: 0,
  });
});

test("the delete of a project deletes its rollup rows and its queued marks", { skip }, async () => {
  await insertSpans([
    span("t1", "a1", `${D1} 10:05:00`, { agent_key: "planner" }),
    span("t5", "e1", `${D1} 10:05:00`, { agent_key: "planner", project_id: HELD }),
  ]);
  await deleteAgentRunRollup(ch.client, P);
  assert.deepEqual(await rollup(), []);
  assert.equal((await rollup(HELD)).length, 1);
  const queued = await ch.client.query({
    query: "SELECT DISTINCT project_id FROM agent_run_rollup_queue",
    format: "JSONEachRow",
  });
  assert.deepEqual(await queued.json(), [{ project_id: HELD }]);
});

// — Helpers ————————————————————————————————————————————————————————————————————

function memoryCursor(): RollupCursor {
  let at: number | null = null;
  return {
    read: async () => at,
    save: async (next) => {
      at = next;
    },
  };
}

/** One span row; it ends a second after it starts. */
function span(trace: string, id: string, startedAt: string, overrides: SpanRow): SpanRow {
  const endedAt = startedAt.replace(
    /:(\d\d)$/,
    (_all, s: string) => `:${String(Number(s) + 1).padStart(2, "0")}`,
  );
  return {
    project_id: P,
    trace_id: trace,
    span_id: id,
    id,
    started_at: startedAt,
    ended_at: endedAt,
    status_code: 1,
    received_at: startedAt,
    version: version++,
    ...overrides,
  };
}

async function insertSpans(rows: SpanRow[]): Promise<void> {
  await ch.client.insert({ table: "spans", values: rows, format: "JSONEachRow" });
}

/**
 * The rollup as a read sees it, by day and trace: marked (`stale` 1, no runs) when the newest mark is
 * as new as the newest build or there is no build, built otherwise; no row for a build with no runs.
 */
async function rollup(projectId = P): Promise<RollupRow[]> {
  const rows = async <T>(query: string) =>
    (
      await ch.client.query({ query, query_params: { projectId }, format: "JSONEachRow" })
    ).json<T>();
  const marks = await rows<{ day: string; trace_id: string; v: string }>(
    `SELECT toString(day) AS day, trace_id, max(version) AS v FROM agent_run_marks
      WHERE project_id = {projectId:String} GROUP BY day, trace_id`,
  );
  const builds = await rows<{
    day: string;
    trace_id: string;
    v: string;
    runs: Fragment[];
  }>(
    `SELECT toString(day) AS day, trace_id, max(version) AS v, argMax(runs, version) AS runs
      FROM agent_run_rollup WHERE project_id = {projectId:String} GROUP BY day, trace_id`,
  );
  const key = (row: { day: string; trace_id: string }) => `${row.day} ${row.trace_id}`;
  const marked = new Map(marks.map((row) => [key(row), BigInt(row.v)]));
  const built = new Map(builds.map((row) => [key(row), row]));
  const out: RollupRow[] = [];
  for (const id of [...new Set([...marked.keys(), ...built.keys()])].sort()) {
    const [day = "", trace_id = ""] = id.split(" ");
    const mark = marked.get(id);
    const build = built.get(id);
    if (mark !== undefined && (!build || mark >= BigInt(build.v))) {
      out.push({ day, trace_id, stale: 1, runs: [] });
    } else if (build && build.runs.length > 0) {
      out.push({ day, trace_id, stale: 0, runs: build.runs });
    }
  }
  return out;
}

/** The distinct trace-days of a table of the rollup, as stored (FINAL). */
async function tableRows(table: string): Promise<string[]> {
  const result = await ch.client.query({
    query: `SELECT DISTINCT concat(toString(day), ' ', trace_id) AS id FROM ${table} FINAL
      WHERE project_id = {projectId:String} ORDER BY id`,
    query_params: { projectId: P },
    format: "JSONEachRow",
  });
  return (await result.json<{ id: string }>()).map((row) => row.id);
}

function fragment(
  agent: string,
  day: string,
  [first, last, ended]: [string, string, string],
  more: Partial<Fragment>,
): Fragment {
  return {
    agent,
    first_at: `${day} ${first}.000000`,
    last_at: `${day} ${last}.000000`,
    ended_at: `${day} ${ended}.000000`,
    failed: 0,
    root_workflow: 0,
    cost: null,
    callers: [],
    invoke_callers: [],
    invoke_counts: [],
    ...more,
  };
}
