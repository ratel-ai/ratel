import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { seedScores } from "@/lib/platform/clickhouse/seed/test-support";
import { testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { holdStatus } from "@/lib/platform/org-hold/store";
import { OTHER_PROJECT, PROJECT, traceDatabase } from "@/lib/synthesis/metrics/trace-fixture";
import { loadDataProbes } from "@/lib/views/dashboards/templates/data";
import { loadReadingCoverage } from "@/lib/views/health/coverage-load";
import { readRunSummaries } from "@/lib/views/health/session-issues/run-summaries";
import { foreignProjectsOfRuns } from "./foreign-project";

/**
 * Single readers of telemetry on ClickHouse (RTL-2248): the dashboard templates' data probes, the
 * root spans an eval's run is checked for foreign projects in, the spans an org hold waits for
 * (past the summary cursor), and the runs of Agent health. The trace fixture seeds ClickHouse.
 */

let database: Awaited<ReturnType<typeof traceDatabase>>;
let db: ReturnType<typeof getDb>;

const NOW = new Date("2026-11-04T00:00:00Z");
const TURN = "9a000000-0000-4000-8000-000000000001";
const FOREIGN_ORG = "33333333-3333-4333-8333-333333333333";
const FOREIGN_PROJECT = "44444444-4444-4444-8444-444444444444";
const EMPTY_PROJECT = "55555555-5555-4555-8555-555555555555";

before(async () => {
  database = await traceDatabase();
  db = drizzle(database.client, { schema: platform }) as unknown as ReturnType<typeof getDb>;
  await seed();
});

after(async () => {
  await database.client.close();
});

test("the dashboard templates' data probes", async () => {
  const full = await loadDataProbes(PROJECT, db);
  assert.deepEqual(full, {
    tables: ["traces", "events", "scores", "sessions", "users"],
    toolCalls: true,
    agents: true,
    scorers: 1,
  });
  const thin = await loadDataProbes(OTHER_PROJECT, db);
  assert.deepEqual(thin, {
    tables: ["traces", "events"],
    toolCalls: false,
    agents: false,
    scorers: 0,
  });
  assert.deepEqual(await loadDataProbes(EMPTY_PROJECT, db), {
    tables: [],
    toolCalls: false,
    agents: false,
    scorers: 0,
  });
});

test("a run whose root span names a project of another organization", async () => {
  const foreign = await foreignProjectsOfRuns(PROJECT, [{ turnId: TURN, ask: "" }], db);
  assert.deepEqual([...foreign], [[TURN, [FOREIGN_PROJECT]]]);
});

test("the spans an org hold waits for: past the summary cursor", async () => {
  const pending = () =>
    holdStatus({ kind: "projects", projectIds: [PROJECT] }, [PROJECT], db).then(
      (status) => status.pendingSummarySpans,
    );
  assert.equal(await pending(), true);
  const cursor = async (receivedAt: string, spanRowId: string) =>
    database.client.query(
      `insert into trace_summary_cursor (id, received_at, span_row_id) values ('otel_spans', $1, $2)
        on conflict (id) do update set received_at = excluded.received_at, span_row_id = excluded.span_row_id`,
      [receivedAt, spanRowId],
    );
  await cursor("2999-01-01T00:00:00Z", "00000000-0000-0000-0000-000000000000");
  assert.equal(await pending(), false);
  // The newest span itself: only spans past it (none of the same time and a higher id) wait.
  const rows = await chRows<{ received_at: string; id: string }>(
    testProcessClickHouse()!.client,
    ch`SELECT toString(received_at) AS received_at, toString(id) AS id FROM spans FINAL
      WHERE project_id = ${PROJECT} ORDER BY received_at DESC, id DESC LIMIT 2`,
  );
  const [newest, second] = rows;
  assert.ok(newest && second);
  await cursor(`${newest.received_at}Z`, newest.id);
  assert.equal(await pending(), false);
  await cursor(`${second.received_at}Z`, second.id);
  assert.equal(await pending(), true);
});

test("Agent health: the runs of the session issues and the traces a reading covers", async () => {
  const window = { from: new Date("2026-11-01T00:00:00Z"), to: NOW };
  const runs = await readRunSummaries(db as never, PROJECT, window);
  assert.deepEqual(
    runs.map((run) => [run.traceId, run.release, run.task]),
    [
      ["r2", null, null],
      ["r1", "2.0.0", "task-1"],
    ],
  );
  assert.deepEqual(
    (await readRunSummaries(db as never, PROJECT, window, 1)).map((run) => run.traceId),
    ["r2"],
  );
  const run = {
    readAt: null,
    windowDays: 7,
    turnsScanned: 0,
    mix: { declared: 0, inferred: 0, otlp: 2 },
  };
  const coverage = await loadReadingCoverage(PROJECT, run, NOW, db as never);
  assert.equal(coverage.runsInWindow, 1);
});

/**
 * PROJECT: a session with an end user, a tool call, an agent, a score and a scorer; its run r1
 * names a project of another organization on its root span (and its own id, which is fine).
 * OTHER_PROJECT: one plain trace.
 */
async function seed(): Promise<void> {
  await database.seed([
    {
      id: "r1",
      startedAt: "2026-11-02T09:00:00Z",
      root: {
        sessionId: "chat-1",
        endUserId: "user-1",
        attributes: {
          "job.project": FOREIGN_PROJECT,
          "job.self": PROJECT,
          "service.version": "2.0.0",
        },
      },
      spans: [{ tool: "search", agentKey: "planner", attributes: { "service.version": "9.9" } }],
    },
    // No agent, model or tool: no run for the coverage. Its root has no release, a child has one.
    {
      id: "r2",
      startedAt: "2026-11-02T11:00:00Z",
      root: { statusCode: 2 },
      spans: [{ name: "step", attributes: { "service.version": "3.0" } }],
    },
    { id: "o1", projectId: OTHER_PROJECT, startedAt: "2026-11-02T10:00:00Z" },
  ]);
  const scorer = "5f0e8a39-6f0e-4a8e-9c5c-0e4a1f1b0001";
  await database.client.exec(`
    insert into organizations (id, name, slug) values ('${FOREIGN_ORG}', 'Them', 'them');
    insert into projects (id, organization_id, name, slug) values
      ('${FOREIGN_PROJECT}', '${FOREIGN_ORG}', 'Theirs', 'theirs'),
      ('${EMPTY_PROJECT}', '${FOREIGN_ORG}', 'Empty', 'empty');
    insert into trace_scorers (id, project_id, name, kind, config, created_by, updated_by) values
      ('${scorer}', '${PROJECT}', 'Polite', 'check', '{}', 'a', 'a');
    insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, started_at,
      ended_at, last_received_at)
    values ('${TURN}', '${PROJECT}', 'chat-1', 'otlp:r1', 'otlp', 'otlp',
      '2026-11-02T09:00:00Z', '2026-11-02T09:01:00Z', '2026-11-02T09:01:00Z');
    update trace_turns set workflow_id = 'task-1' where id = '${TURN}';
  `);
  await seedScores([
    {
      projectId: PROJECT,
      scorerId: scorer,
      traceId: "r1",
      value: 1,
      passed: true,
      traceStartedAt: new Date("2026-11-02T09:00:00Z"),
      scoredAt: new Date("2026-11-02T09:10:00Z"),
    },
  ]);
}
