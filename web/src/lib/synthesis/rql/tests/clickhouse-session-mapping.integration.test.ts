import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as run from "@/lib/ledger/turns/run-sessions-test-support";
import { dayOf } from "@/lib/platform/clickhouse/backfill";
import { reconcile } from "@/lib/platform/clickhouse/reconcile";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import "@/lib/ingest/trace-events/clickhouse-write";
import { createPgRqlExecutor } from "../adapters/pg-executor";
import { compileRql } from "../compile";
import type { RqlExecutor } from "../ports/executor";
import { createRqlGate, runRql } from "../run";
import { backfillToClickHouse } from "./clickhouse-backfill-fixture";
import { createRqlTestClickHouse, type RqlTestClickHouse } from "./clickhouse-support";
import { pglitePoolOf } from "./test-support";

/**
 * The sessions of a project with its own session key (ADR-0026), in RQL on either engine. The place
 * of the key (`otel_spans.session_key_rank`) is in Postgres only: the summary sweep and
 * `settleRunSessions` read it there, and ClickHouse gets the session ids that they chose. So the
 * exports here arrive through ingest, and reach ClickHouse through its direct write.
 */

const KEY = "order_ref";
const skip = CLICKHOUSE_SKIP;

/** The session of each trace. The child that names it arrives before, with and after its root. */
const SESSION_OF = { a: "order-1001", b: "order-1001", c: "order-1002", d: "conv-d" };
const QUERIES = {
  events: "select trace_id, session_id, count(*) as n from events group by trace_id, session_id",
  traces: "select trace_id, session_id from traces",
  sessions: "select session_id from sessions",
  tool_calls: "select trace_id, session_id from tool_calls",
};

let ch: RqlTestClickHouse;
let pglite: PGlite;
let db: run.Db;
let restore: () => Promise<void>;
let onPostgres: RqlExecutor;

before(async () => {
  if (skip) return;
  ch = await createRqlTestClickHouse();
  restore = await setClickHouseForWrites(ch.telemetry.settings);
  pglite = await createMigratedPGlite();
  await pglite.exec(`insert into projects (id, organization_id, name, slug)
    values ('${run.PROJECT_ID}', gen_random_uuid(), 'One', 'one')`);
  db = drizzle(pglite, { schema }) as unknown as run.Db;
  onPostgres = createPgRqlExecutor(pglitePoolOf(pglite));

  const mapped = { [KEY]: SESSION_OF.a };
  const tool = (session: string | null, attributes = {}) => {
    const span = run.tool(session);
    Object.assign(span.attributes, attributes);
    return span;
  };
  for (const spans of [
    // The root names another session with the standard key: the project's key on a child wins.
    inTrace("a", [tool("conv-a", mapped)]),
    inTrace("a", [run.workflow("conv-a"), run.chat("conv-a")]),
    inTrace("b", [run.workflow("conv-b"), run.chat("conv-b")]),
    inTrace("b", [tool("conv-b", mapped)]),
    inTrace("c", [run.workflow("conv-c", { [KEY]: SESSION_OF.c }), tool(null)]),
    inTrace("d", [run.workflow(SESSION_OF.d), tool(null)]),
  ]) {
    await run.send(db, spans, { sessionKeys: [KEY] });
    await run.build(db);
    await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  }
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  await pglite.close();
});

test("RQL gives the same session ids of a mapped project on Postgres and on ClickHouse", {
  skip,
}, async () => {
  await assertSameRows();
  const traces = Object.fromEntries(await rows(QUERIES.traces, ch.executor));
  assert.deepEqual(
    traces,
    Object.fromEntries(Object.entries(SESSION_OF).map(([name, id]) => [traceOf(name), id])),
  );
  assert.deepEqual(await rows(QUERIES.sessions, ch.executor), [
    ["conv-d"],
    ["order-1001"],
    ["order-1002"],
  ]);
});

test("the reconcile finds no difference, and the backfill changes no session", {
  skip,
}, async () => {
  const { differences } = await reconcile(ch.telemetry.client, db, {
    from: dayOf(Date.now() - 86_400_000),
    to: dayOf(Date.now() + 86_400_000),
    projectIds: [run.PROJECT_ID],
    log: () => {},
  });
  assert.deepEqual(differences, []);
  await backfillToClickHouse(ch, db, [run.PROJECT_ID]);
  await assertSameRows();
});

async function assertSameRows(): Promise<void> {
  for (const [source, query] of Object.entries(QUERIES)) {
    const postgres = await rows(query, onPostgres);
    assert.ok(postgres.length > 0, `${source}: rows`);
    assert.deepEqual(await rows(query, ch.executor), postgres, source);
  }
}

async function rows(query: string, executor: RqlExecutor): Promise<unknown[][]> {
  const compiled = await compileRql(query, { now: new Date() });
  assert.ok(compiled.ok, `${query}: ${JSON.stringify(compiled)}`);
  const result = await runRql(
    compiled,
    { projectId: run.PROJECT_ID },
    { executor, gate: createRqlGate(), observe: async () => {} },
  );
  assert.ok(result.ok, `${query}: ${JSON.stringify(result)}`);
  return [...result.rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

function traceOf(name: string): string {
  return name.repeat(32);
}

function inTrace(name: string, spans: ReturnType<typeof run.span>[]) {
  return spans.map((span) => ({ ...span, traceId: traceOf(name) }));
}
