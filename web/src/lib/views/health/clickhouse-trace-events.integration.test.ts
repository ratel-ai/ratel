import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { telemetryReadStore, withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { loadLiveEvents } from "./evidence";
import { loadCoverage } from "./hallucinations/page-queries";
import { listRecentSessions, listToolSessions } from "./issue-judge/check";
import { knownSessions } from "./issue-judge/find";
import { eventsOfSessions, sessionsOfEvents, spanAliases } from "./issue-judge/issue-events";
import { listReadRuns } from "./issue-judge/reads";
import { readSessionTexts } from "./session-issues/session-story";

/**
 * Agent health's reads of `trace_events` give the same answer from ClickHouse as from Postgres
 * (RTL-2267): the evidence drawer's live events, the Hallucinations coverage probes, and the
 * issue judge's sessions, events, span aliases, runs and session texts. Events are seeded in
 * Postgres and reach ClickHouse through the backfill. Without `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "77777777-7777-4777-8777-777777777777";
const NOW = new Date("2026-11-05T00:00:00Z");
const WINDOW = { from: new Date("2026-11-01T00:00:00Z"), to: new Date("2026-11-04T00:00:00Z") };
const id = (n: number) => `e0000000-0000-4000-8000-00000000000${n}`;

let client: PGlite;
// biome-ignore lint/suspicious/noExplicitAny: each reader takes its own narrow Drizzle type.
let db: any;
let ch: RqlTestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  client = await createMigratedPGlite();
  db = drizzle(client, { schema });
  await seed();
  ch = await createRqlTestClickHouse();
  await backfillToClickHouse(ch, db, [PROJECT, OTHER], NOW.getTime());
  restore = await setClickHouseForWrites(ch.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  await client.close();
});

test("the evidence drawer's live events", { skip }, async () => {
  const events = await same("loadLiveEvents", () =>
    loadLiveEvents(PROJECT, [id(1), id(2), id(6), id(9)], db),
  );
  assert.deepEqual([...events.keys()].sort(), [id(1), id(2), id(6)]);
  assert.equal(events.get(id(1))?.resultEmpty, false);
  assert.equal(events.get(id(6))?.resultEmpty, null);
});

test("the Hallucinations coverage", { skip }, async () => {
  const coverage = await same("loadCoverage", () => loadCoverage(PROJECT, WINDOW, db));
  assert.equal(coverage.requestedToolIds, true);
  assert.equal(coverage.errorText, true);
  const late = { from: new Date("2026-11-03T00:00:00Z"), to: WINDOW.to };
  const none = await same("loadCoverage late", () => loadCoverage(PROJECT, late, db));
  assert.equal(none.requestedToolIds, false);
});

test("the issue judge's sessions in a window", { skip }, async () => {
  const recent = await same("listRecentSessions", () =>
    listRecentSessions(db, PROJECT, WINDOW, 10),
  );
  assert.deepEqual(recent, ["s3", "s2", "s1"]);
  await same("listRecentSessions limit", () => listRecentSessions(db, PROJECT, WINDOW, 2));
  const tools = await same("listToolSessions", () =>
    listToolSessions(db, PROJECT, ["book"], WINDOW, 10),
  );
  assert.deepEqual(tools, ["s1"]);
});

test("the sessions a proposal names that the project has", { skip }, async () => {
  const known = await same("knownSessions", () => knownSessions(PROJECT, ["s1", "s3", "nope"], db));
  assert.deepEqual([...known].sort(), ["s1", "s3"]);
});

test("an issue's events and sessions", { skip }, async () => {
  const events = await same("eventsOfSessions", () => eventsOfSessions(PROJECT, ["s1", "s2"], db));
  assert.equal(events.length, 6);
  const sessions = await same("sessionsOfEvents", () =>
    sessionsOfEvents(PROJECT, [id(1), id(4), id(9)], db),
  );
  assert.equal(sessions.size, 2);
  const aliases = await same("spanAliases", () =>
    spanAliases(
      PROJECT,
      [
        { sessionId: "s1", steps: [], issueEventIds: [id(1), id(2), id(3)] },
        { sessionId: "s2", steps: [], issueEventIds: [id(4)] },
      ],
      db,
    ),
  );
  assert.deepEqual(
    [...(aliases.get("s1")?.entries() ?? [])],
    [
      ["aaa1", id(1)],
      ["bbb2", id(2)],
    ],
  );
});

test("the runs a read question reads", { skip }, async () => {
  const runs = await same("listReadRuns", () => listReadRuns(db, PROJECT, WINDOW, 10));
  assert.deepEqual(
    runs.map((run) => [run.sessionId, run.flagged]),
    [
      ["s3", true],
      ["s1", true],
      ["s2", false],
    ],
  );
  await same("listReadRuns limit", () => listReadRuns(db, PROJECT, WINDOW, 1));
});

test("a session's texts", { skip }, async () => {
  const read = (session: string) => async () =>
    (await readSessionTexts(db, PROJECT, session, WINDOW)).map((row) => ({
      ...row,
      at_ms: Number(row.at_ms),
    }));
  const s1 = await same("readSessionTexts s1", read("s1"));
  assert.equal(s1[0]?.hits, "a,b");
  assert.equal(s1[0]?.at_ms, Date.parse("2026-11-02T09:00:00.124Z"));
  const s2 = await same("readSessionTexts s2", read("s2"));
  assert.equal(s2.find((row) => row.type === "otlp_model_call")?.prompt, "Book me a flight");
  const s3 = await same("readSessionTexts s3", read("s3"));
  assert.equal(s3[0]?.query, "payload q");
  assert.equal(s3[0]?.hits, null);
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

/**
 * Three sessions in the window: s1 a search (hits, a result_empty flag, a time that rounds up),
 * an asked-for tool and a failed call; s2 a skill run then an answered model call (its time only
 * the received time); s3 a search whose query is in the payload, then a model call cut off. One
 * event of another project and one outside the window.
 */
async function seed(): Promise<void> {
  const row = (
    n: number,
    type: string,
    session: string,
    at: string | null,
    payload: Record<string, unknown>,
    more: { trace?: string; span?: string; tool?: string; query?: string; error?: string } = {},
    project = PROJECT,
    received = at ?? "2026-11-02T09:10:00Z",
  ) => {
    const text = (value: string | undefined) => (value ? `'${value}'` : "null");
    return `('${id(n)}', '${project}', '${type}', 'c${n}', '${session}', ${text(more.trace)},
      ${text(more.span)}, ${text(more.tool)}, ${text(more.query)}, ${text(more.error)},
      ${at ? `'${at}'` : "null"}, '${received}', 'otlp', '${JSON.stringify(payload)}')`;
  };
  const hits = [{ tool_id: "a" }, { tool_id: "b" }, { x: 1 }, { tool_id: "c" }, { tool_id: "d" }];
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'Agent', 'agent'), ('${OTHER}', '${ORG}', 'Other', 'other');
    insert into trace_events (id, project_id, type, client_event_id, session_id, trace_id, span_id,
        tool_id, query, error_message, occurred_at, received_at, ingest_source, payload) values
      ${row(1, "search", "s1", "2026-11-02T09:00:00.123756Z", { hits, result_empty: false }, { trace: "t1", span: "AAA1", query: "find flights" })},
      ${row(2, "invoke_start", "s1", "2026-11-02T09:00:01Z", { requested_tool_id: "bookx" }, { trace: "t1", span: "BBB2", tool: "book" })},
      ${row(3, "invoke_error", "s1", "2026-11-02T09:00:02Z", { error: { code: 1 } }, { trace: "t1", span: "aaa1", tool: "book", error: "tool failed badly" })},
      ${row(5, "skill_invoke", "s2", "2026-11-02T09:09:00Z", {})},
      ${row(4, "otlp_model_call", "s2", null, { prompt: "Book me a flight", finish_reason: "stop" }, { trace: "t2" })},
      ${row(6, "search", "s3", "2026-11-03T08:00:00Z", { query: "payload q", hits: [], result_empty: "no" })},
      ${row(7, "otlp_model_call", "s3", "2026-11-03T08:01:00Z", { finish_reason: "length" })},
      ${row(8, "search", "s1", "2026-11-04T08:00:00Z", {}, { query: "late" })},
      ${row(9, "search", "s1", "2026-11-02T09:00:00Z", {}, { query: "other" }, OTHER)};
  `);
}
