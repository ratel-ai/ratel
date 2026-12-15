import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { loadLiveEvents } from "./evidence";
import { loadCoverage } from "./hallucinations/page-queries";
import { listRecentSessions, listToolSessions } from "./issue-judge/check";
import { knownSessions } from "./issue-judge/find";
import { eventsOfSessions, sessionsOfEvents, spanAliases } from "./issue-judge/issue-events";
import { listReadRuns } from "./issue-judge/reads";
import { readSessionTexts } from "./session-issues/session-story";

/**
 * Agent health's reads of `trace_events` on ClickHouse (RTL-2267): the evidence drawer's live
 * events, the Hallucinations coverage probes, and the issue judge's sessions, events, span
 * aliases, runs and session texts. Events are seeded in ClickHouse.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "77777777-7777-4777-8777-777777777777";
const WINDOW = { from: new Date("2026-11-01T00:00:00Z"), to: new Date("2026-11-04T00:00:00Z") };
const id = (n: number) => `e0000000-0000-4000-8000-00000000000${n}`;

let client: PGlite;
// biome-ignore lint/suspicious/noExplicitAny: each reader takes its own narrow Drizzle type.
let db: any;

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema });
  await seed();
});

after(async () => {
  await client.close();
});

test("the evidence drawer's live events", async () => {
  const events = await loadLiveEvents(PROJECT, [id(1), id(2), id(6), id(9)]);
  assert.deepEqual([...events.keys()].sort(), [id(1), id(2), id(6)]);
  assert.equal(events.get(id(1))?.resultEmpty, false);
  assert.equal(events.get(id(6))?.resultEmpty, null);
});

test("the Hallucinations coverage", async () => {
  const coverage = await loadCoverage(PROJECT, WINDOW, db);
  assert.equal(coverage.requestedToolIds, true);
  assert.equal(coverage.errorText, true);
  const late = { from: new Date("2026-11-03T00:00:00Z"), to: WINDOW.to };
  const none = await loadCoverage(PROJECT, late, db);
  assert.equal(none.requestedToolIds, false);
});

test("the issue judge's sessions in a window", async () => {
  assert.deepEqual(await listRecentSessions(PROJECT, WINDOW, 10), ["s3", "s2", "s1"]);
  assert.deepEqual(await listRecentSessions(PROJECT, WINDOW, 2), ["s3", "s2"]);
  assert.deepEqual(await listToolSessions(PROJECT, ["book"], WINDOW, 10), ["s1"]);
});

test("the sessions a proposal names that the project has", async () => {
  const known = await knownSessions(PROJECT, ["s1", "s3", "nope"]);
  assert.deepEqual([...known].sort(), ["s1", "s3"]);
});

test("an issue's events and sessions", async () => {
  const events = await eventsOfSessions(PROJECT, ["s1", "s2"]);
  assert.equal(events.length, 6);
  const sessions = await sessionsOfEvents(PROJECT, [id(1), id(4), id(9)]);
  assert.equal(sessions.size, 2);
  const aliases = await spanAliases(PROJECT, [
    { sessionId: "s1", steps: [], issueEventIds: [id(1), id(2), id(3)] },
    { sessionId: "s2", steps: [], issueEventIds: [id(4)] },
  ]);
  assert.deepEqual(
    [...(aliases.get("s1")?.entries() ?? [])],
    [
      ["aaa1", id(1)],
      ["bbb2", id(2)],
    ],
  );
});

test("the runs a read question reads", async () => {
  const runs = await listReadRuns(PROJECT, WINDOW, 10);
  assert.deepEqual(
    runs.map((run) => [run.sessionId, run.flagged]),
    [
      ["s3", true],
      ["s1", true],
      ["s2", false],
    ],
  );
  assert.deepEqual(
    (await listReadRuns(PROJECT, WINDOW, 1)).map((run) => run.sessionId),
    ["s3"],
  );
});

test("a session's texts", async () => {
  const read = async (session: string) =>
    (await readSessionTexts(PROJECT, session, WINDOW)).map((row) => ({
      ...row,
      at_ms: Number(row.at_ms),
    }));
  const s1 = await read("s1");
  assert.equal(s1[0]?.hits, "a,b");
  assert.equal(s1[0]?.at_ms, Date.parse("2026-11-02T09:00:00.124Z"));
  const s2 = await read("s2");
  assert.equal(s2.find((row) => row.type === "otlp_model_call")?.prompt, "Book me a flight");
  const s3 = await read("s3");
  assert.equal(s3[0]?.query, "payload q");
  assert.equal(s3[0]?.hits, null);
});

/**
 * Three sessions in the window: s1 a search (hits, a result_empty flag, a time that rounds up),
 * an asked-for tool and a failed call; s2 a skill run then an answered model call (its time only
 * the received time); s3 a search whose query is in the payload, then a model call cut off. One
 * event of another project and one outside the window.
 */
/** `2026-11-02T09:00:00.123756Z` as ClickHouse's `2026-11-02 09:00:00.123756`. */
const chTime = (iso: string) => {
  const [date, time = ""] = iso.replace("Z", "").split("T");
  const [whole, fraction = ""] = time.split(".");
  return `${date} ${whole}.${fraction.padEnd(6, "0")}`;
};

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
  ) => ({
    id: id(n),
    projectId: project,
    type,
    clientEventId: `c${n}`,
    sessionId: session,
    traceId: more.trace ?? null,
    spanId: more.span ?? null,
    toolId: more.tool ?? null,
    query: more.query ?? null,
    errorMessage: more.error ?? null,
    // A ClickHouse time keeps the microseconds a JS Date drops (the rounding of `at_ms`).
    occurredAt: at ? (chTime(at) as unknown as Date) : null,
    receivedAt: new Date(received),
    ingestSource: "otlp",
    payload,
  });
  const hits = [{ tool_id: "a" }, { tool_id: "b" }, { x: 1 }, { tool_id: "c" }, { tool_id: "d" }];
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'Agent', 'agent'), ('${OTHER}', '${ORG}', 'Other', 'other');
  `);
  await seedTraceEvents([
    row(
      1,
      "search",
      "s1",
      "2026-11-02T09:00:00.123756Z",
      { hits, result_empty: false },
      { trace: "t1", span: "AAA1", query: "find flights" },
    ),
    row(
      2,
      "invoke_start",
      "s1",
      "2026-11-02T09:00:01Z",
      { requested_tool_id: "bookx" },
      { trace: "t1", span: "BBB2", tool: "book" },
    ),
    row(
      3,
      "invoke_error",
      "s1",
      "2026-11-02T09:00:02Z",
      { error: { code: 1 } },
      { trace: "t1", span: "aaa1", tool: "book", error: "tool failed badly" },
    ),
    row(5, "skill_invoke", "s2", "2026-11-02T09:09:00Z", {}),
    row(
      4,
      "otlp_model_call",
      "s2",
      null,
      { prompt: "Book me a flight", finish_reason: "stop" },
      { trace: "t2" },
    ),
    row(6, "search", "s3", "2026-11-03T08:00:00Z", {
      query: "payload q",
      hits: [],
      result_empty: "no",
    }),
    row(7, "otlp_model_call", "s3", "2026-11-03T08:01:00Z", { finish_reason: "length" }),
    row(8, "search", "s1", "2026-11-04T08:00:00Z", {}, { query: "late" }),
    row(9, "search", "s1", "2026-11-02T09:00:00Z", {}, { query: "other" }, OTHER),
  ]);
}
