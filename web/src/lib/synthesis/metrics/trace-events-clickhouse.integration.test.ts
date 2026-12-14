import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { type StepFlowQuery, stepFlowQuery } from "@/lib/contracts/query";
import { telemetryReadStore, withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import { runStepFlow } from "@/lib/synthesis/metrics/step-flow";
import { loadTraceSteps } from "@/lib/synthesis/metrics/steps";
import { ORG, PROJECT, traceDatabase } from "@/lib/synthesis/metrics/trace-fixture";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";

/**
 * The step flow reads its trace events from ClickHouse as from Postgres (RTL-2268): a skill the
 * SDK loaded without a span (`skill_invoke`) and the trace of a runtime turn placed in an intent.
 * The seed is the one of `step-flow.integration.test.ts`; it reaches ClickHouse through the
 * backfill. Without `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
const SCOPE = { since: new Date("2026-11-02T00:00:00Z"), until: new Date("2026-11-03T00:00:00Z") };
const env = (name: string) => ({ attributes: { "deployment.environment.name": name } });
const OTHER_PROJECT = "99999999-1111-4111-8111-111111111111";

let database: Awaited<ReturnType<typeof traceDatabase>>;
let ch: RqlTestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  database = await traceDatabase();
  await database.seed([
    {
      id: "t1",
      startedAt: "2026-11-02T09:00:00Z",
      root: { ...env("prod"), agentKey: "planner" },
      spans: [
        { tool: "search", mcpServer: "crm" },
        { tool: "read", mcpServer: "crm" },
        // The server's side of the same call.
        { mcpServer: "crm", parentSpanId: "t1-1", after: 2.5 },
        { tool: "answer" },
        { tool: "send", mcpServer: "mail" },
        { tool: "close" },
        { spanClass: "llm_call", model: "big", after: 6 },
        // The provider's span inside the framework's one.
        { spanClass: "llm_call", model: "big", parentSpanId: "t1-6", after: 6.5 },
        { spanClass: "llm_call", model: "small", after: 7 },
      ],
    },
    {
      id: "t2",
      startedAt: "2026-11-02T10:00:00Z",
      root: { ...env("prod"), agentKey: "planner" },
      spans: [
        { tool: "read", agentKey: "writer", after: 3 },
        { tool: "read", after: 2 },
        { tool: "search", after: 1 },
      ],
    },
    {
      id: "t3",
      startedAt: "2026-11-02T11:00:00Z",
      root: { ...env("staging"), agentKey: "writer" },
      spans: [
        { tool: "read", skill: "triage" },
        { tool: "answer", skill: "triage" },
      ],
    },
    { id: "t4", startedAt: "2026-11-02T12:00:00Z", root: env("prod") },
    { id: "t5", startedAt: "2026-11-03T00:00:00Z", spans: [{ tool: "search" }] },
  ]);
  const turn = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  await database.client.exec(`
    insert into projects (id, organization_id, name, slug) values
      ('${OTHER_PROJECT}', '${ORG}', 'Other', 'other');
    insert into trace_events (id, project_id, client_event_id, trace_id, type, schema_version, session_id, occurred_at, skill_id, payload)
    values (gen_random_uuid(), '${PROJECT}', 'e1', 't3', 'skill_invoke', 1, 's', '2026-11-02T11:00:09Z', 'refund', '{}'),
      ('${turn(9)}', '${PROJECT}', 'e2', 't2', 'invoke_start', 1, 's', '2026-11-02T10:00:01Z', null, '{}');
    insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, started_at, ended_at, last_received_at) values
      ('${turn(1)}', '${PROJECT}', 's', 'otlp:t1', 'otlp', 'otlp', '2026-11-02T09:00:00Z', '2026-11-02T09:01:00Z', '2026-11-02T09:01:00Z'),
      ('${turn(2)}', '${PROJECT}', 's', 'declared:x', 'declared', 'runtime', '2026-11-02T10:00:00Z', '2026-11-02T10:01:00Z', '2026-11-02T10:01:00Z'),
      ('${turn(4)}', '${PROJECT}', 's', 'otlp:t4', 'otlp', 'otlp', '2026-11-02T12:00:00Z', '2026-11-02T12:01:00Z', '2026-11-02T12:01:00Z'),
      ('${turn(5)}', '${OTHER_PROJECT}', 's', 'otlp:t3', 'otlp', 'otlp', '2026-11-02T11:00:00Z', '2026-11-02T11:01:00Z', '2026-11-02T11:01:00Z');
    insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id, occurred_at, received_at) values
      ('${turn(2)}', '${PROJECT}', 1, 'invoke', 'invoke_start', '${turn(9)}', '2026-11-02T10:00:01Z', '2026-11-02T10:00:01Z');
    insert into trace_topics (project_id, topic_id, name, input_hash) values
      ('${PROJECT}', 'refunds', 'Refunds', 'h'), ('${OTHER_PROJECT}', 'secret', 'Secret', 'h');
    insert into trace_turn_topics (turn_id, project_id, topic_id, verdict, started_at) values
      ('${turn(1)}', '${PROJECT}', 'refunds', 'topic', '2026-11-02T09:00:00Z'),
      ('${turn(2)}', '${PROJECT}', 'refunds', 'topic', '2026-11-02T10:00:00Z'),
      ('${turn(4)}', '${PROJECT}', null, 'none', '2026-11-02T12:00:00Z'),
      ('${turn(5)}', '${OTHER_PROJECT}', 'secret', 'topic', '2026-11-02T11:00:00Z');
  `);
  ch = await createRqlTestClickHouse();
  await backfillToClickHouse(
    ch,
    database.db,
    [PROJECT],
    new Date("2026-11-04T00:00:00Z").getTime(),
  );
  restore = await setClickHouseForWrites(ch.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  await database.client.close();
});

test("the skill steps, with a skill loaded without a span", { skip }, async () => {
  const read = await same("loadTraceSteps skill", () =>
    loadTraceSteps(PROJECT, {}, SCOPE, ["skill", "tool"], database.db),
  );
  assert.ok(
    read.traces.some((trace) =>
      trace.steps.some((step) => step.kind === "skill" && step.name === "refund"),
    ),
  );
  await same("runStepFlow skill", () =>
    runStepFlow(PROJECT, stepFlowQuery("skill", { start: "none" }), SCOPE, database.db),
  );
});

test("the intent a trace starts from, through a runtime turn's events", { skip }, async () => {
  const flow = await same("runStepFlow intent", () =>
    runStepFlow(
      PROJECT,
      stepFlowQuery("tool", { start: "intent" as StepFlowQuery["start"] }),
      SCOPE,
      database.db,
    ),
  );
  assert.ok(JSON.stringify(flow).includes("Refunds"));
});

async function same<T>(label: string, read: () => Promise<T>): Promise<T> {
  const pg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", () => {
    assert.equal(telemetryReadStore(), "clickhouse");
    return read();
  });
  assert.deepEqual(fromCh, pg, label);
  return pg;
}
