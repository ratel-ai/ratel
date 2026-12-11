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
  for (const [traceId, values] of Object.entries(PROPERTIES))
    await database.client.query(
      "update otel_trace_summaries set properties = $1::jsonb where trace_id = $2",
      [JSON.stringify(values), traceId],
    );
  await database.client.exec(`
    update otel_trace_summaries set end_user_id = 'u1', session_id = 's1' where trace_id in ('t1', 't2');
    update otel_trace_summaries set end_user_id = 'u2', session_id = 's2' where trace_id = 't3';
    insert into trace_property_keys (project_id, name, state, source) values
      ('${PROJECT}', 'organization', 'indexed', 'standard'),
      ('${PROJECT}', 'plan', 'indexed', 'user'),
      ('${PROJECT}', 'tenant', 'detected', 'user'),
      ('${PROJECT}', 'user', 'indexed', 'standard');
  `);
  await seedTasks(database.client);
}

/**
 * Tasks: t1 runs checkout (its OTLP turn) and refund (one of its events is a step of a runtime
 * turn), t2 runs refund. The other project has a run of checkout on a trace named t3: it is no run
 * of this project's t3.
 */
async function seedTasks(client: TraceDatabase["client"]) {
  const turn = (n: number) => `00000000-0000-4000-8000-00000000010${n}`;
  await client.exec(`
    insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at, workflow_id) values
      ('${turn(1)}', '${PROJECT}', 's1', 'otlp:t1', 'otlp', 'otlp', 'closed', '2026-11-02T09:10:00Z', '2026-11-02T09:11:00Z', '2026-11-02T09:11:00Z', 'checkout'),
      ('${turn(2)}', '${PROJECT}', 's1', 'inferred:e1', 'inferred', 'runtime', 'closed', '2026-11-02T09:10:00Z', '2026-11-02T09:11:00Z', '2026-11-02T09:11:00Z', 'refund'),
      ('${turn(3)}', '${PROJECT}', 's1', 'otlp:t2', 'otlp', 'otlp', 'closed', '2026-11-02T09:40:00Z', '2026-11-02T09:41:00Z', '2026-11-02T09:41:00Z', 'refund'),
      ('${turn(4)}', '${OTHER_PROJECT}', 's9', 'otlp:t3', 'otlp', 'otlp', 'closed', '2026-11-02T11:00:00Z', '2026-11-02T11:01:00Z', '2026-11-02T11:01:00Z', 'secret');
    insert into trace_events (id, project_id, client_event_id, trace_id, type, schema_version, session_id, occurred_at, payload)
    values ('${turn(5)}', '${PROJECT}', 'task-e1', 't1', 'invoke_start', 1, 's1', '2026-11-02T09:10:30Z', '{}');
    insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id, occurred_at, received_at)
    values ('${turn(2)}', '${PROJECT}', 1, 'invoke', 'invoke_start', '${turn(5)}', '2026-11-02T09:10:30Z', '2026-11-02T09:10:30Z');
  `);
}
