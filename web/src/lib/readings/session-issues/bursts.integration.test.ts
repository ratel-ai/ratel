import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { type BoundReadDb, supplementaryReadTimeoutMs } from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { fingerprintError } from "@/lib/readings/trace-problems/fingerprint";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import {
  type Db,
  ORGANIZATION_ID,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import {
  BURST_BASELINE_DAYS,
  loadRecentBursts,
  RECENT_BURST_MS,
  type RecentBurst,
  readRecentBursts,
} from "./bursts";

/**
 * The day's bursts for Overview (RC-396), over stored events: an error in
 * several sessions within minutes is a burst, one older than a day is not
 * read, one session retrying or a tool that fails all week is none, only the
 * failed calls are read, and a failed read is no bursts, never a failed page.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW_MS = Date.UTC(2026, 10, 9, 12);
const NOW = new Date(NOW_MS);
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const QUIET_PROJECT_ID = "44444444-4444-4444-8444-444444444444";
/** The defaults, whatever the environment says. */
/** Bursts in as few sessions as a burst needs (two): the fixtures are small; the threshold has its own case below. */
const T = { ...resolveProblemThresholds({}), minIssueSessions: 2 };
const DOWN = "503 Service Unavailable: upstream crm did not respond";
const PROMPT = "PROMPT-TEXT-THAT-MUST-STAY-IN-THE-DATABASE";

let database: Promise<{ client: PGlite; db: Db }> | null = null;

function seeded(): Promise<{ client: PGlite; db: Db }> {
  database ??= (async () => {
    const { client, db } = await setupDb();
    await client.exec(`
      insert into projects (id, organization_id, name, slug) values
        ('${OTHER_PROJECT_ID}', '${ORGANIZATION_ID}', 'Other', 'other'),
        ('${QUIET_PROJECT_ID}', '${ORGANIZATION_ID}', 'Quiet', 'quiet');
    `);
    const event = (
      projectId: string,
      type: string,
      sessionId: string | null,
      toolId: string | null,
      agoMs: number,
      error: string | null,
      payload: Record<string, unknown> = {},
    ) =>
      client.query(
        `insert into trace_events (id, project_id, type, session_id, occurred_at, received_at, client_event_id, tool_id, took_ms, error_message, payload)
         values ($1, $2, $3, $4, $5, $5, $6, $7, 250, $8, $9::jsonb)`,
        [
          randomUUID(),
          projectId,
          type,
          sessionId,
          new Date(NOW_MS - agoMs).toISOString(),
          randomUUID(),
          toolId,
          error,
          JSON.stringify(payload),
        ],
      );
    const failed = (
      sessionId: string,
      toolId: string,
      agoMs: number,
      error: string = DOWN,
      projectId = PROJECT_ID,
    ) => event(projectId, "invoke_error", sessionId, toolId, agoMs, error);

    // Three hours ago: crm_lookup's service is down for six minutes, in four sessions (one of them retried).
    for (const [sessionId, ago] of [
      ["s1", 0],
      ["s2", 1],
      ["s3", 2],
      ["s1", 3],
      ["s4", 6],
    ] as const)
      await failed(sessionId, "crm_lookup", 3 * HOUR - ago * MIN);
    // The same tool rejecting arguments in three sessions an hour ago: another cause, a burst of its own. Through the gateway, the error in the payload.
    for (const [sessionId, ago] of [
      ["s5", 0],
      ["s6", 2],
      ["s7", 4],
    ] as const) {
      await event(PROJECT_ID, "gateway_error", sessionId, "crm_lookup", HOUR - ago * MIN, null, {
        error: "validation_failed: account_id is required",
        messages: [{ role: "user", content: PROMPT }],
      });
    }
    // Two days ago: an outage of another tool, in three sessions. Too old for Overview.
    for (const [sessionId, ago] of [
      ["o1", 0],
      ["o2", 1],
      ["o3", 2],
    ] as const)
      await failed(sessionId, "send_email", 2 * DAY - ago * MIN, "502 Bad Gateway");
    // One session retrying four times within a minute: several errors, one session.
    for (let i = 0; i < 4; i += 1)
      await failed("lonely", "save_note", 5 * HOUR - i * 10_000, "429 Too Many Requests");
    // A tool that fails every twenty minutes all week, a different session each time: three within ten minutes is its usual rate.
    for (let i = 0; i < 7 * 24 * 3; i += 1)
      await failed(`steady-${i}`, "flaky_search", i * 20 * MIN + 30_000, "index not ready");
    // Not failed calls, or not in a session, at the time of the outage: never read.
    for (const sessionId of ["s1", "s2", "s3"])
      await event(PROJECT_ID, "invoke_end", sessionId, "crm_lookup", 3 * HOUR, null);
    for (let i = 0; i < 3; i += 1)
      await event(PROJECT_ID, "invoke_error", null, "orphan_tool", 2 * HOUR - i * MIN, DOWN);
    await event(PROJECT_ID, "otlp_model_call", "s1", null, 3 * HOUR, null, {
      error: DOWN,
      messages: [{ role: "user", content: PROMPT }],
    });
    // Another project's outage, now.
    for (const [sessionId, ago] of [
      ["x1", 0],
      ["x2", 1],
      ["x3", 2],
    ] as const)
      await failed(sessionId, "ledger_export", 30 * MIN - ago * MIN, DOWN, OTHER_PROJECT_ID);
    return { client, db };
  })();
  return database;
}

const brief = (bursts: readonly RecentBurst[]) =>
  bursts.map((burst) => [
    burst.toolId,
    burst.error.errorClass,
    burst.sessions,
    burst.errors,
    burst.bursts,
  ]);

test("a burst in the last day is read with its tool, its cause, the sessions hit and the id the Errors list opens", async () => {
  const { db } = await seeded();
  const bursts = await readRecentBursts(db, { projectId: PROJECT_ID, now: NOW, thresholds: T });
  // The widest first; two causes of one tool are two bursts.
  assert.deepEqual(brief(bursts), [
    ["crm_lookup", "server", 4, 5, 1],
    ["crm_lookup", "validation", 3, 3, 1],
  ]);
  const [down, rejected] = bursts;
  assert.equal(down!.groupId, `crm_lookup|${fingerprintError(DOWN).key}`);
  assert.deepEqual([down!.startAt, down!.endAt], [NOW_MS - 3 * HOUR, NOW_MS - 3 * HOUR + 6 * MIN]);
  assert.equal(
    rejected!.groupId,
    `crm_lookup|${fingerprintError("validation_failed: account_id is required").key}`,
    "the payload's error stands in when the column is empty",
  );
});

test("no burst, no row: an outage older than a day, one session retrying and a tool that fails all week are none", async () => {
  const { db } = await seeded();
  const bursts = await readRecentBursts(db, { projectId: PROJECT_ID, now: NOW, thresholds: T });
  for (const tool of ["send_email", "save_note", "flaky_search", "orphan_tool"])
    assert.ok(!bursts.some((burst) => burst.toolId === tool), tool);
  assert.equal(RECENT_BURST_MS, DAY);
  assert.equal(BURST_BASELINE_DAYS, 7);

  // Two days ago the older outage was the news, and today's had not happened.
  assert.deepEqual(
    brief(
      await readRecentBursts(db, {
        projectId: PROJECT_ID,
        now: new Date(NOW_MS - 2 * DAY + 10 * MIN),
        thresholds: T,
      }),
    ),
    [["send_email", "server", 3, 3, 1]],
  );
  // A day and a bit after today's outages, nothing is left to show.
  assert.deepEqual(
    await readRecentBursts(db, {
      projectId: PROJECT_ID,
      now: new Date(NOW_MS + DAY + HOUR),
      thresholds: T,
    }),
    [],
  );

  // A burst in fewer sessions than an issue needs to be shown is not one here either: with four, only the outage in four sessions is left.
  assert.deepEqual(
    (
      await readRecentBursts(db, {
        projectId: PROJECT_ID,
        now: NOW,
        thresholds: { ...T, minIssueSessions: 4 },
      })
    ).map((burst) => [burst.toolId, burst.sessions]),
    [["crm_lookup", 4]],
  );

  // Each project reads its own; one with no events reads nothing.
  assert.deepEqual(
    brief(await readRecentBursts(db, { projectId: OTHER_PROJECT_ID, now: NOW, thresholds: T })),
    [["ledger_export", "server", 3, 3, 1]],
  );
  assert.deepEqual(
    await readRecentBursts(db, { projectId: QUIET_PROJECT_ID, now: NOW, thresholds: T }),
    [],
  );
});

test("the tool's usual error rate is the baseline: the same three errors are a burst only where the tool rarely fails", async () => {
  const { db } = await seeded();
  // flaky_search fails three times in any ten minutes; a stricter gap leaves runs of one, a looser one long runs at its usual rate.
  const loose = await readRecentBursts(db, {
    projectId: PROJECT_ID,
    now: NOW,
    thresholds: { ...T, burstWindowMs: 30 * MIN },
  });
  assert.ok(
    !loose.some((burst) => burst.toolId === "flaky_search"),
    "dense, but no denser than it is all week",
  );
  // With no multiple to clear, the same stretch counts.
  const anything = await readRecentBursts(db, {
    projectId: PROJECT_ID,
    now: NOW,
    thresholds: { ...T, burstWindowMs: 30 * MIN, burstRateMultiple: 0 },
  });
  assert.ok(anything.some((burst) => burst.toolId === "flaky_search"));
});

test("only failed calls are read, capped, and the payload stays in the database but for its error", async () => {
  const { db } = await seeded();
  const statements: SQL[] = [];
  const spy = {
    execute: (query: SQL) => (statements.push(query), db.execute(query)),
  } as unknown as BoundReadDb;
  await readRecentBursts(spy, { projectId: PROJECT_ID, now: NOW, thresholds: T });
  assert.equal(statements.length, 2, "the day's failed calls, then one count per tool");
  for (const statement of statements) {
    const { sql: text, params } = new PgDialect().sqlToQuery(statement);
    const bound = (pattern: RegExp) =>
      [...(text.match(pattern)?.[1] ?? "").matchAll(/\$(\d+)/g)].map(
        (match) => params[Number(match[1]) - 1],
      );
    assert.deepEqual(bound(/project_id = (\$\d+)/), [PROJECT_ID]);
    assert.deepEqual(
      bound(/type in \(([^)]*)\)/),
      ["invoke_error", "gateway_error"],
      "error rows only",
    );
    assert.doesNotMatch(text, /payload(?!->>'error')/);
    assert.doesNotMatch(text, /select\s+\*|\.\*/);
  }
  const rows = await db.execute<Record<string, unknown>>(statements[0]!);
  assert.ok(rows.rows.length > 0 && !JSON.stringify(rows.rows).includes(PROMPT));
  assert.ok(rows.rows.every((row) => row.session_id !== null && row.tool_id !== null));
  // The baseline is counted only for tools that failed in several sessions today: not for the one session that retried.
  const counted = new PgDialect().sqlToQuery(statements[1]!).params;
  assert.ok(counted.includes("crm_lookup") && counted.includes("flaky_search"));
  assert.ok(!counted.includes("save_note") && !counted.includes("send_email"));

  // A cap that cuts the day short still reads the newest rows: the newest burst survives it.
  assert.deepEqual(
    brief(
      await readRecentBursts(db, { projectId: PROJECT_ID, now: NOW, thresholds: T, rowLimit: 12 }),
    ),
    [["crm_lookup", "validation", 3, 3, 1]],
  );
});

test("the read is bounded by the supplementary timeout, and a failed read is no bursts", async () => {
  const { db } = await seeded();
  assert.deepEqual(
    brief(
      await loadRecentBursts(
        { projectId: PROJECT_ID, now: NOW, thresholds: T },
        db as unknown as BoundReadDb,
      ),
    ).length,
    2,
  );

  const timeouts: unknown[] = [];
  const failing = {
    transaction: async (run: (tx: unknown) => Promise<unknown>) =>
      run({
        execute: async (query: SQL) => {
          timeouts.push(...new PgDialect().sqlToQuery(query).params);
          throw new Error("canceling statement due to statement timeout");
        },
      }),
  } as unknown as BoundReadDb;
  await assert.rejects(
    loadRecentBursts({ projectId: PROJECT_ID, now: NOW }, failing),
    /statement timeout/,
  );
  assert.deepEqual(timeouts, ["statement_timeout", String(supplementaryReadTimeoutMs())]);

  const reported: string[] = [];
  const bursts = await loadOrFallback<RecentBurst[]>(
    {
      operation: "overview_error_bursts",
      distinctId: `project:${PROJECT_ID}`,
      fallback: [],
      load: () => loadRecentBursts({ projectId: PROJECT_ID, now: NOW }, failing),
    },
    {
      logError: (message) => void reported.push(message),
      reportServerException: async () => undefined,
    },
  );
  assert.deepEqual(bursts, []);
  assert.deepEqual(reported, ["read degraded to fallback"]);
});

// Opened in `before`, so the tests share it: a database a test opens is given back when that test ends.
test.before(() => seeded());

test.after(async () => {
  if (database) await (await database).client.close();
});
