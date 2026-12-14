import { writeTurnTracesToClickHouse } from "@/lib/ledger/turns/clickhouse-write";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import {
  OTHER_PROJECT,
  PROJECT,
  seedMetricParity,
  type traceDatabase,
} from "@/lib/synthesis/metrics/trace-fixture";

type TraceDatabase = Awaited<ReturnType<typeof traceDatabase>>;

const PROPERTIES: Record<string, Record<string, string>> = {
  t1: { organization: "acme", plan: "pro" },
  t2: { organization: "acme", plan: "team" },
  t3: { organization: "globex", plan: "pro" },
  t4: { organization: "globex" },
  t7: { organization: "acme", plan: "pro" },
};

/** The parity fixture, with trace properties, users, sessions and tasks on it. */
export async function seedPropertyParity(database: TraceDatabase): Promise<void> {
  await seedMetricParity(database);
  // The summaries are in ClickHouse: `update` stages them, and writes back what it changed.
  await database.update(`
    ${Object.entries(PROPERTIES)
      .map(
        ([traceId, values]) =>
          `update otel_trace_summaries set properties = '${JSON.stringify(values)}'::jsonb where trace_id = '${traceId}';`,
      )
      .join("\n")}
    update otel_trace_summaries set end_user_id = 'u1', session_id = 's1' where trace_id in ('t1', 't2');
    update otel_trace_summaries set end_user_id = 'u2', session_id = 's2' where trace_id = 't3';
  `);
  await database.client.exec(`
    insert into trace_property_keys (project_id, name, state, source) values
      ('${PROJECT}', 'organization', 'indexed', 'standard'),
      ('${PROJECT}', 'plan', 'indexed', 'user'),
      ('${PROJECT}', 'tenant', 'detected', 'user'),
      ('${PROJECT}', 'user', 'indexed', 'standard');
  `);
  await seedTasks(database);
}

/**
 * Tasks: t1 runs checkout (its OTLP turn) and refund (one of its events is a step of a runtime
 * turn), t2 runs refund. The other project has a run of checkout on a trace named t3: it is no run
 * of this project's t3.
 */
async function seedTasks(database: TraceDatabase) {
  const turn = (n: number) => `00000000-0000-4000-8000-00000000010${n}`;
  await seedTraceEvents([
    {
      id: turn(5),
      projectId: PROJECT,
      clientEventId: "task-e1",
      traceId: "t1",
      type: "invoke_start",
      schemaVersion: 1,
      sessionId: "s1",
      occurredAt: new Date("2026-11-02T09:10:30Z"),
      payload: {},
    },
  ]);
  await database.client.exec(`
    insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at, workflow_id) values
      ('${turn(1)}', '${PROJECT}', 's1', 'otlp:t1', 'otlp', 'otlp', 'closed', '2026-11-02T09:10:00Z', '2026-11-02T09:11:00Z', '2026-11-02T09:11:00Z', 'checkout'),
      ('${turn(2)}', '${PROJECT}', 's1', 'inferred:e1', 'inferred', 'runtime', 'closed', '2026-11-02T09:10:00Z', '2026-11-02T09:11:00Z', '2026-11-02T09:11:00Z', 'refund'),
      ('${turn(3)}', '${PROJECT}', 's1', 'otlp:t2', 'otlp', 'otlp', 'closed', '2026-11-02T09:40:00Z', '2026-11-02T09:41:00Z', '2026-11-02T09:41:00Z', 'refund'),
      ('${turn(4)}', '${OTHER_PROJECT}', 's9', 'otlp:t3', 'otlp', 'otlp', 'closed', '2026-11-02T11:00:00Z', '2026-11-02T11:01:00Z', '2026-11-02T11:01:00Z', 'secret');
    insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id, occurred_at, received_at)
    values ('${turn(2)}', '${PROJECT}', 1, 'invoke', 'invoke_start', '${turn(5)}', '2026-11-02T09:10:30Z', '2026-11-02T09:10:30Z');
  `);
  // The task list of each trace reaches ClickHouse as the turn ledger writes it.
  await writeTurnTracesToClickHouse(database.db as never, PROJECT, [turn(1), turn(2), turn(3)]);
  await writeTurnTracesToClickHouse(database.db as never, OTHER_PROJECT, [turn(4)]);
}
