import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { ClickHouseClient } from "@clickhouse/client";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { spansReader } from "@/lib/ingest/otlp/clickhouse-write";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import {
  buildQueuedAgentRuns,
  markedTraceDays,
  type RollupCursor,
  recordAgentRunCoverage,
  stringArray,
} from "@/lib/platform/clickhouse/agent-run-rollup";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "@/lib/platform/clickhouse/test-support";
import { writeClickHouse } from "@/lib/platform/clickhouse/write";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import "@/lib/synthesis/traces/clickhouse-write";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import { clickHouseAgentActivity } from "../adapters/clickhouse-activity";
import {
  createDrizzleAgentOverrideStore,
  createDrizzleAgentStore,
} from "../adapters/drizzle-store";
import type { AgentWindow } from "../domain/types";

/**
 * RTL-17: the agents activity (the list, the handoffs, the runs per day and the environments) read
 * from ClickHouse gives the same figures as the Postgres read; ADR-0029: so does the read of the
 * agent run rollup, after a build, with trace-days marked since it, and after the next build. The spans reach both stores through
 * the dual write (ADR-0025). Against `TEST_CLICKHOUSE_URL`; without it, nothing runs here.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const T0 = Date.parse("2026-11-10T09:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 86_400_000;
const WINDOW: AgentWindow = { since: new Date(T0 - HOUR), until: new Date(T0 + 3 * DAY) };
const AGENTS = ["supervisor", "researcher", "writer", "planner"];

type TestDb = Parameters<typeof createDrizzleAgentStore>[0] &
  Parameters<typeof createDrizzleAgentOverrideStore>[0] &
  NonNullable<Parameters<typeof insertOtelSpans>[2]> &
  NonNullable<Parameters<typeof refreshTraceSummaries>[1]>;

const skip = CLICKHOUSE_SKIP;
let ch: TestClickHouse;
let restore: () => Promise<void>;
let client: PGlite;
let db: TestDb;

before(async () => {
  if (skip) return;
  ch = await createTestClickHouse();
  restore = await setClickHouseForWrites(ch.settings);
  ({ client, db } = await seeded());
});

after(async () => {
  if (skip) return;
  await client?.close();
  await restore();
  await ch.drop();
});

test("ClickHouse gives the Postgres figures: windows, environments, window edges, merges and hidden agents", {
  skip,
}, async () => {
  const postgres = createDrizzleAgentStore(db);
  const clickhouse = createDrizzleAgentStore(db, { activity: clickHouseAgentActivity(ch.client) });
  const windows: [string, AgentWindow][] = [
    ["the whole window", WINDOW],
    ["staging only", { ...WINDOW, environment: "staging" }],
    ["an environment with no trace", { ...WINDOW, environment: "nowhere" }],
    // Starts and ends inside runs: a run is cut at both edges.
    [
      "edges inside runs",
      { since: new Date(T0 + DAY + 30 * 60_000), until: new Date(T0 + 2 * DAY + 7 * HOUR) },
    ],
  ];
  const check = async (label: string) => {
    for (const [name, window] of windows) {
      for (const showHidden of [true, false]) {
        const expected = await postgres.readActivity(PROJECT_ID, window, { showHidden });
        const actual = await clickhouse.readActivity(PROJECT_ID, window, { showHidden });
        assert.deepEqual(actual, expected, `${label}, ${name}, showHidden ${showHidden}`);
      }
    }
  };

  const whole = await postgres.readActivity(PROJECT_ID, WINDOW);
  // The seed has what the rules decide on: failures by status and by `error.type` alone, handoffs
  // counted by `invoke_agent` and by traces, two environments and more than one day.
  assert.deepEqual(
    whole.agents.filter((row) => row.workflow).map((row) => row.key),
    [AGENTS[0]],
  );
  assert.ok(whole.agents.some((row) => row.errors > 0 && row.errors < row.calls));
  assert.ok(whole.handoffs.length >= 4);
  assert.deepEqual(whole.environments, ["prod", "staging"]);
  assert.ok([...whole.dailyRuns.values()].some((days) => days.filter((n) => n > 0).length > 1));
  const errorTypeOnly = await postgres.readActivity(PROJECT_ID, {
    since: new Date(T0 + 5 * DAY),
    until: new Date(T0 + 5 * DAY + HOUR),
  });
  assert.deepEqual(
    errorTypeOnly.agents.map(({ key, calls, errors }) => ({ key, calls, errors })),
    [{ key: "writer", calls: 1, errors: 1 }],
  );
  assert.deepEqual(
    await clickhouse.readActivity(PROJECT_ID, {
      since: new Date(T0 + 5 * DAY),
      until: new Date(T0 + 5 * DAY + HOUR),
    }),
    errorTypeOnly,
    "a run failed by error.type alone",
  );

  await check("no override");
  const overrides = createDrizzleAgentOverrideStore(db);
  await overrides.changeOverride(
    PROJECT_ID,
    { agentKey: "writer", mergedInto: "researcher" },
    "user_1",
  );
  await overrides.changeOverride(PROJECT_ID, { agentKey: "planner", hidden: true }, "user_1");
  await overrides.changeOverride(
    PROJECT_ID,
    { agentKey: "supervisor", displayName: "Boss" },
    "user_1",
  );
  await check("writer merged into researcher, planner hidden, supervisor renamed");
});

test("ClickHouse reads the newest version of a span, not a moved or replaced one", {
  skip,
}, async () => {
  const window = { since: new Date(T0 + 6 * DAY), until: new Date(T0 + 8 * DAY) };
  const moved = span(9_000, { at: 6 * DAY + HOUR, traceId: traceId(9_000), agentKey: "mover" });
  await insertOtelSpans(PROJECT_ID, [moved], db);
  // Written again: another day (another ClickHouse sorting key), an error and a cost.
  await insertOtelSpans(
    PROJECT_ID,
    [
      {
        ...moved,
        startedAt: new Date(T0 + 7 * DAY + HOUR),
        endedAt: new Date(T0 + 7 * DAY + HOUR + 500),
        statusCode: 2,
        costUsd: "0.5",
      },
    ],
    db,
    { onConflict: "update" },
  );
  const clickhouse = createDrizzleAgentStore(db, { activity: clickHouseAgentActivity(ch.client) });
  const activity = await clickhouse.readActivity(PROJECT_ID, window);
  assert.deepEqual(
    activity.agents.map(({ key, calls, errors, costUsd }) => ({ key, calls, errors, costUsd })),
    [{ key: "mover", calls: 1, errors: 1, costUsd: 0.5 }],
  );
  assert.deepEqual(activity.dailyRuns.get("mover"), [0, 1]);
  assert.deepEqual(activity, await createDrizzleAgentStore(db).readActivity(PROJECT_ID, window));
});

test("the rollup read gives the span read's and Postgres' figures: built, marked, rebuilt, at odd window edges", {
  skip,
}, async () => {
  const postgres = createDrizzleAgentStore(db);
  const reads = {
    spans: createDrizzleAgentStore(db, {
      activity: clickHouseAgentActivity(ch.client, { read: "spans" }),
    }),
    rollup: createDrizzleAgentStore(db, {
      activity: clickHouseAgentActivity(ch.client, { read: "rollup" }),
    }),
  };
  const windows: [string, AgentWindow][] = [
    ["the whole window", WINDOW],
    ["staging only", { ...WINDOW, environment: "staging" }],
    ["an environment with no trace", { ...WINDOW, environment: "nowhere" }],
    ["two weeks", { since: new Date(T0 - 2 * DAY), until: new Date(T0 + 12 * DAY) }],
    [
      "edges inside runs",
      { since: new Date(T0 + DAY + 30 * 60_000), until: new Date(T0 + 2 * DAY + 7 * HOUR) },
    ],
    [
      "edges at odd times",
      {
        since: new Date(T0 + 17 * 60_000 + 23_456),
        until: new Date(T0 + 2 * DAY + 13 * HOUR + 41 * 60_000 + 7_890),
      },
    ],
    [
      "odd edges, prod only",
      {
        since: new Date(T0 + 17 * 60_000 + 23_456),
        until: new Date(T0 + 2 * DAY + 13 * HOUR + 41 * 60_000 + 7_890),
        environment: "prod",
      },
    ],
    ["ninety minutes", { since: new Date(T0 + 10 * 60_000), until: new Date(T0 + 100 * 60_000) }],
  ];
  const check = async (label: string) => {
    for (const [name, window] of windows) {
      for (const showHidden of [true, false]) {
        const expected = await postgres.readActivity(PROJECT_ID, window, { showHidden });
        for (const [read, store] of Object.entries(reads)) {
          const actual = await store.readActivity(PROJECT_ID, window, { showHidden });
          assert.deepEqual(
            actual,
            expected,
            `${label}, ${name}, ${read} read, showHidden ${showHidden}`,
          );
        }
      }
    }
  };
  const cursor = memoryCursor();
  const build = () => buildQueuedAgentRuns(ch.client, cursor, { lagMs: 0 });

  // The migration covered all time (no span yet then). Without coverage the rollup read refuses.
  await ch.client.command({ query: "TRUNCATE TABLE agent_run_rollup_coverage" });
  await assert.rejects(reads.rollup.readActivity(PROJECT_ID, WINDOW), /does not cover/);
  await insertOtelSpans(PROJECT_ID, workflowRuns(), db);
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  // Each trace-day was written after the migration, so the queue holds every one of them.
  await build();
  await recordAgentRunCoverage(ch.client, new Date(0));
  assert.equal(await markedCount(), 0);
  const workflows = await postgres.readActivity(PROJECT_ID, WINDOW);
  assert.ok(workflows.agents.some((row) => row.key === "pipeline" && row.workflow));
  assert.ok(workflows.agents.some((row) => row.key === "reviewer" && !row.workflow));
  await check("built");

  await changeSpans();
  assert.ok((await markedCount()) > 0);
  await check("changed and marked, not built");
  await build();
  assert.equal(await markedCount(), 0);
  await check("built again");

  const overrides = createDrizzleAgentOverrideStore(db);
  await overrides.changeOverride(PROJECT_ID, { agentKey: "writer", mergedInto: null }, "user_1");
  await overrides.changeOverride(
    PROJECT_ID,
    { agentKey: "critic", mergedInto: "supervisor" },
    "user_1",
  );
  await overrides.changeOverride(PROJECT_ID, { agentKey: "planner", hidden: false }, "user_1");
  await check("critic merged into its caller, writer split again");
  await insertOtelSpans(
    PROJECT_ID,
    variedSpans()
      .slice(100, 130)
      .map((row) => ({ ...row, costUsd: "0.003" })),
    db,
    { onConflict: "update" },
  );
  assert.ok((await markedCount()) > 0);
  await check("merged, changed and marked");

  // Traces marked while a read runs (after it listed the marked traces), merged: the read still
  // finds their builds, as they were when it listed them.
  await build();
  const marks = `INSERT INTO agent_run_marks (project_id, day, trace_id, version)
    SELECT project_id, day, trace_id, toUInt64(toUnixTimestamp64Micro(now64(6)))
    FROM agent_run_rollup FINAL
    WHERE project_id = {projectId:String} AND day = toDate({day:DateTime64(6, 'UTC')})`;
  let marked = false;
  const racing = afterFirst(ch.client, "agent_run_rollup_coverage", async () => {
    await ch.client.command({
      query: marks,
      query_params: { projectId: PROJECT_ID, day: "2026-11-11 00:00:00" },
    });
    await ch.client.command({ query: "OPTIMIZE TABLE agent_run_marks FINAL" });
    await ch.client.command({ query: "OPTIMIZE TABLE agent_run_rollup FINAL" });
    marked = true;
  });
  const racingRead = createDrizzleAgentStore(db, {
    activity: clickHouseAgentActivity(racing, { read: "rollup" }),
  });
  assert.deepEqual(
    await racingRead.readActivity(PROJECT_ID, WINDOW),
    await postgres.readActivity(PROJECT_ID, WINDOW),
  );
  assert.ok(marked);

  // A long list of traces to read from the spans (a day written again): 4,900 marked trace-days of
  // 32-character ids, more than the default `max_query_size` holds twice.
  await ch.client.command({
    query: `INSERT INTO agent_run_marks (project_id, day, trace_id, version)
      SELECT {projectId:String}, toDate('2026-11-11'), lower(hex(MD5(toString(number)))),
        toUInt64(toUnixTimestamp64Micro(now64(6)))
      FROM numbers(4900)`,
    query_params: { projectId: PROJECT_ID },
  });
  assert.deepEqual(
    await reads.rollup.readActivity(PROJECT_ID, WINDOW),
    await postgres.readActivity(PROJECT_ID, WINDOW),
    "4,900 traces read from the spans",
  );
});

/** The client, with `hook` run once after its first query that names `text` returns. */
function afterFirst(
  client: ClickHouseClient,
  text: string,
  hook: () => Promise<void>,
): ClickHouseClient {
  let done = false;
  return new Proxy(client, {
    get(target, name, receiver) {
      const value = Reflect.get(target, name, receiver);
      if (name !== "query" || typeof value !== "function") return value;
      return async (params: { query: string }) => {
        const result = await value.call(target, params);
        if (!done && params.query.includes(text)) {
          done = true;
          await hook();
        }
        return result;
      };
    },
  });
}

test("a list of trace ids in the query text reads back as written, whatever its characters", {
  skip,
}, async () => {
  const values = ["plain", "o'brien", "back\\slash", "{projectId:String}", "a\\'b", "", "ünï"];
  const result = await ch.client.query({
    query: `SELECT ${stringArray(values)} AS v`,
    query_params: { projectId: "x" },
    format: "JSONEachRow",
  });
  assert.deepEqual(await result.json(), [{ v: values }]);
});

/**
 * Workflow runs: `pipeline` starts at a root `invoke_workflow` span late on one day and goes on
 * after midnight (its root span is in another day piece than its other spans); `reviewer` runs a
 * nested `invoke_workflow` step (it has a parent), which does not make it a workflow.
 */
function workflowRuns(): NewOtelSpan[] {
  const midnight = 2 * DAY - 9 * HOUR; // T0 is 09:00: the second midnight after it.
  return [
    span(9_200, {
      at: midnight - 2 * 60_000,
      traceId: traceId(9_200),
      agentKey: "pipeline",
      operationName: "invoke_workflow",
    }),
    span(9_201, { at: midnight + 60_000, traceId: traceId(9_200), agentKey: "pipeline" }),
    span(9_202, { at: midnight + 3 * 60_000, traceId: traceId(9_200), agentKey: "pipeline" }),
    span(9_203, {
      at: midnight - 60_000,
      traceId: traceId(9_203),
      agentKey: "reviewer",
      operationName: "invoke_agent",
    }),
    span(9_204, {
      at: midnight + 30_000,
      traceId: traceId(9_203),
      agentKey: "reviewer",
      operationName: "invoke_workflow",
      parentSpanId: spanId(9_203),
    }),
  ];
}

/**
 * Changes after a build, as ingest and the write sites make them: a span written again unchanged,
 * new versions (cost, status, `error.type`, agent, no agent, caller), a span moved to the next day,
 * deleted spans and a new trace.
 */
async function changeSpans(): Promise<void> {
  const varied = variedSpans();
  const at = (index: number) => varied[index] as NewOtelSpan;
  const changed: NewOtelSpan[] = [
    ...varied.slice(0, 20),
    { ...at(20), costUsd: "0.25" },
    { ...at(21), statusCode: 2, attributes: { "deployment.environment": "prod" } },
    { ...at(22), statusCode: 1, attributes: { ...at(22).attributes, "error.type": "late" } },
    { ...at(23), agentKey: "critic" },
    { ...at(24), agentKey: null, callerAgentKey: null },
    { ...at(25), callerAgentKey: "critic", operationName: "invoke_agent" },
    {
      ...at(26),
      startedAt: new Date(at(26).startedAt.getTime() + DAY),
      endedAt: new Date(at(26).endedAt.getTime() + DAY),
    },
    span(9_100, { at: DAY + 2 * HOUR, traceId: traceId(9_100), agentKey: "critic" }),
    span(9_101, {
      at: DAY + 2 * HOUR + 5,
      traceId: traceId(9_100),
      agentKey: "critic",
      callerAgentKey: "supervisor",
      operationName: "invoke_agent",
      attributes: { "error.type": "boom" },
    }),
  ];
  await insertOtelSpans(PROJECT_ID, changed, db, { onConflict: "update" });
  const gone = varied.slice(40, 46).map((row) => row.id);
  await client.query(
    `delete from otel_spans where id in (${gone.map((id) => `'${id}'`).join(", ")})`,
  );
  await writeClickHouse(
    db,
    spansReader,
    gone.map((key) => ({ projectId: PROJECT_ID, key })),
  );
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
}

async function markedCount(): Promise<number> {
  const result = await ch.client.query({
    query: `SELECT count() AS n FROM (${markedTraceDays("project_id = {projectId:String}")})`,
    query_params: { projectId: PROJECT_ID },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ n: string }>();
  return Number(row?.n);
}

function memoryCursor(): RollupCursor {
  let at: number | null = null;
  return {
    read: async () => at,
    save: async (next) => {
      at = next;
    },
  };
}

// — Seed ————————————————————————————————————————————————————————————————————

async function seeded(): Promise<{ client: PGlite; db: TestDb }> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent'),
      ('${OTHER_PROJECT_ID}', '${ORGANIZATION_ID}', 'Other', 'other');
  `);
  const db = drizzle(client, { schema }) as unknown as TestDb;
  await insertOtelSpans(PROJECT_ID, [...variedSpans(), errorTypeRun()], db);
  // Another project's spans, in the same traces and window: never read.
  await insertOtelSpans(
    OTHER_PROJECT_ID,
    variedSpans()
      .slice(0, 50)
      .map((row) => ({
        ...row,
        id: row.id.replace("00000000-", "99999999-"),
        projectId: OTHER_PROJECT_ID,
        statusCode: 2,
      })),
    db,
  );
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  return { client, db };
}

/**
 * 60 traces over three days, 10 spans each: failures by status, by `error.type` only and by both,
 * nested callers, self-calls, nested workflow steps, spans with no agent, runs across midnight, and two environments.
 */
function variedSpans(): NewOtelSpan[] {
  return Array.from({ length: 600 }, (_, index) => {
    const agent = (index * 7 + Math.floor(index / 10)) % 5;
    const trace = index % 60;
    const nestedWorkflow = agent === 1 && index % 4 === 1;
    return span(5_000 + index, {
      at: ((index * 37) % 72) * HOUR + index * 11,
      traceId: traceId(5_000 + trace),
      durationMs: 50 + ((index * 131) % 4_000),
      agentKey: AGENTS[agent] ?? null,
      callerAgentKey: index % 3 === 0 ? null : (AGENTS[(agent + (index % 3)) % 4] ?? null),
      operationName:
        agent === 0
          ? "invoke_workflow"
          : index % 4 === 0
            ? "invoke_agent"
            : nestedWorkflow
              ? "invoke_workflow"
              : null,
      // A workflow step nested in an agent's run: it does not make that agent a workflow.
      parentSpanId: nestedWorkflow ? spanId(4_999) : null,
      costUsd: index % 2 === 0 ? String((index % 17) / 1_000_000) : null,
      statusCode: index % 41 === 0 ? 2 : 1,
      attributes: {
        ...(index % 29 === 0 ? { "error.type": "timeout" } : { note: "x" }),
        "deployment.environment": trace % 3 === 0 ? "staging" : "prod",
      },
    });
  });
}

/** One run of `writer`, five days in, failed by `error.type` alone. */
function errorTypeRun(): NewOtelSpan {
  return span(8_000, {
    at: 5 * DAY + 60_000,
    traceId: traceId(8_000),
    agentKey: "writer",
    attributes: { "error.type": "rate_limited" },
  });
}

function traceId(index: number): string {
  return index.toString(16).padStart(32, "0");
}

function spanId(index: number): string {
  return index.toString(16).padStart(16, "0");
}

function span(index: number, overrides: Partial<NewOtelSpan> & { at: number }): NewOtelSpan {
  const { at, durationMs = 100, ...rest } = overrides;
  return {
    id: `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
    projectId: PROJECT_ID,
    receivedAt: new Date(T0 + at),
    traceId: traceId(100 + index),
    spanId: spanId(index),
    parentSpanId: null,
    name: "span",
    kind: 1,
    spanClass: "other",
    startedAt: new Date(T0 + at),
    endedAt: new Date(T0 + at + durationMs),
    durationMs,
    statusCode: 1,
    serviceName: null,
    scopeName: "fixture",
    operationName: null,
    providerName: null,
    model: null,
    inputTokens: null,
    outputTokens: null,
    cachedTokens: null,
    reasoningTokens: null,
    costUsd: null,
    searchOrigin: null,
    searchTarget: null,
    searchQuery: null,
    searchTopK: null,
    searchHitCount: null,
    experimentName: null,
    experimentArm: null,
    experimentRole: null,
    experimentAttrs: {},
    attributes: {},
    attrsTruncated: false,
    ...rest,
  };
}
