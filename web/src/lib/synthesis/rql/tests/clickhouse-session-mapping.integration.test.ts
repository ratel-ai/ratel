import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as run from "@/lib/ledger/turns/run-sessions-test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import "@/lib/ingest/trace-events/clickhouse-write";
import { compileRql } from "../compile";
import { createRqlGate, runRql } from "../run";
import { createProcessRqlClickHouse, type RqlTestClickHouse } from "./clickhouse-support";

/**
 * The sessions of a project with its own session key (ADR-0026), in RQL. The exports arrive
 * through ingest, and the summary sweep and `settleRunSessions` choose the session ids that RQL
 * reads in ClickHouse.
 */

const KEY = "order_ref";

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

before(async () => {
  pglite = await createMigratedPGlite();
  await pglite.exec(`insert into projects (id, organization_id, name, slug)
    values ('${run.PROJECT_ID}', gen_random_uuid(), 'One', 'one')`);
  db = drizzle(pglite, { schema }) as unknown as run.Db;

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
  // The sweep reads a span from ClickHouse once it is a minute old: a sweep two minutes later.
  const now = Date.now();
  mock.method(Date, "now", () => now + 120_000);
  try {
    await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  } finally {
    mock.restoreAll();
  }
  ch = await createProcessRqlClickHouse();
});

after(async () => {
  await ch.drop();
  await pglite.close();
});

test("RQL gives the session ids of a mapped project", async () => {
  for (const [source, query] of Object.entries(QUERIES)) {
    assert.ok((await rows(query)).length > 0, `${source}: rows`);
  }
  // A tool call carries the session of its trace.
  assert.deepEqual(
    await rows(QUERIES.tool_calls),
    Object.entries(SESSION_OF).map(([name, id]) => [traceOf(name), id]),
  );
  const traces = Object.fromEntries(await rows(QUERIES.traces));
  assert.deepEqual(
    traces,
    Object.fromEntries(Object.entries(SESSION_OF).map(([name, id]) => [traceOf(name), id])),
  );
  assert.deepEqual(await rows(QUERIES.sessions), [["conv-d"], ["order-1001"], ["order-1002"]]);
});

async function rows(query: string): Promise<unknown[][]> {
  const compiled = await compileRql(query, { now: new Date(), content: "allowed" });
  assert.ok(compiled.ok, `${query}: ${JSON.stringify(compiled)}`);
  const result = await runRql(
    compiled,
    { projectId: run.PROJECT_ID },
    { executor: ch.executor, gate: createRqlGate(), observe: async () => {} },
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
