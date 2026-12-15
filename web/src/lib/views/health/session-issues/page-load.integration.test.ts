import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  buildProblemsDemo,
  problemsDemoEventId,
  problemsDemoRows,
} from "@/lib/console/seed/problems-demo";
import { insertProblemsDemo } from "@/lib/console/seed/problems-demo-store";
import { type BoundReadDb, supplementaryReadTimeoutMs } from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import {
  DEFAULT_PROBLEM_ROW_LIMIT,
  problemEventsQuery,
  problemRowLimit,
  readProblemEvents,
  readSessionProblemEvents,
  readToolMedians,
} from "@/lib/readings/session-issues/queries";
import { traceSessionIssues } from "@/lib/readings/session-issues/schema";
import { analyzeProblems, detectInstances } from "@/lib/readings/trace-problems/analyze";
import { toolMedians } from "@/lib/readings/trace-problems/detect-session";
import { errorGroupId } from "@/lib/readings/trace-problems/errors";
import { fingerprintError } from "@/lib/readings/trace-problems/fingerprint";
import { buildTimelines } from "@/lib/readings/trace-problems/timeline";
import type { ProblemEventRow } from "@/lib/readings/trace-problems/types";
import {
  type Db,
  ORGANIZATION_ID,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { loadProblemsPage, readProblemsPage, unavailableProblemsPage } from "./page-load";
import { buildProblemsPage } from "./page-model";
import { DEFAULT_PROBLEMS_QUERY, type ProblemsQuery } from "./paths";
import {
  loadSessionIssue,
  readSessionIssue,
  type SessionIssueMarks,
  unavailableSessionIssue,
} from "./session-marks";
import {
  loadSessionIssuesSummary,
  type SessionIssuesSummaryModel,
  sessionIssuesSummary,
} from "./summary-row";

/**
 * The page's read over the stored session issues demo: what comes back is
 * what the generator's own rows say, the window and the row limit cut it, the
 * payload stays in the database, and a failed read is not an empty project.
 */

const DAY = 86_400_000;
const ANCHOR_MS = Date.UTC(2026, 10, 9, 12);
const NOW = new Date(ANCHOR_MS);
/** A second project with rows of its own, and a third with none. */
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const EMPTY_PROJECT_ID = "44444444-4444-4444-8444-444444444444";
const PROMPT = "PROMPT-TEXT-THAT-MUST-STAY-IN-THE-DATABASE";
const MONTH: ProblemsQuery = { ...DEFAULT_PROBLEMS_QUERY, days: 30 };

const demo = buildProblemsDemo({ anchorMs: ANCHOR_MS });
/** The generator's own rows, under the ids they are stored with (the id orders events that share a timestamp). */
// Read back, a row also says where it ran, a model call's cached input, its run and how a model call ended: the demo sends none of them.
const generated: ProblemEventRow[] = problemsDemoRows(demo.events).map((row) => ({
  ...row,
  id: problemsDemoEventId(PROJECT_ID, row.id),
  segment: null,
  cachedTokens: null,
  traceId: null,
  finishReason: null,
}));
const oldestAt = Math.min(...generated.map((row) => row.at));
const newestFirst = [...generated].sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
const window = (days: number) => ({ from: new Date(ANCHOR_MS - days * DAY), to: NOW });

let database: Promise<{ client: PGlite; db: Db }> | null = null;

/** One database for the file: the demo under the project, a few rows under another, and rows the read must leave out. */
function seeded(): Promise<{ client: PGlite; db: Db }> {
  database ??= (async () => {
    const { client, db } = await setupDb();
    await client.exec(`
      insert into projects (id, organization_id, name, slug) values
        ('${OTHER_PROJECT_ID}', '${ORGANIZATION_ID}', 'Other', 'other'),
        ('${EMPTY_PROJECT_ID}', '${ORGANIZATION_ID}', 'Empty', 'empty');
    `);
    await insertProblemsDemo(client, PROJECT_ID, demo.events);
    await insertProblemsDemo(client, OTHER_PROJECT_ID, demo.events.slice(0, 40));
    const insert = (
      projectId: string,
      type: string,
      sessionId: string | null,
      payload: Record<string, unknown>,
    ) =>
      client.query(
        `insert into trace_events (id, project_id, type, session_id, occurred_at, received_at, client_event_id, tool_id, took_ms, payload)
         values ($1, $2, $3, $4, $5, $5, $6, 'crm_lookup', 40, $7::jsonb)`,
        [
          randomUUID(),
          projectId,
          type,
          sessionId,
          new Date(ANCHOR_MS - DAY).toISOString(),
          randomUUID(),
          JSON.stringify(payload),
        ],
      );
    // In the project and the window, but not what the detectors read: a call outside any session, and an event of another type.
    await insert(PROJECT_ID, "invoke_end", null, {});
    await insert(PROJECT_ID, "upstream_connect", "ses-other-type", {});
    // A model call as content capture leaves it, and a size that is not a number.
    await insert(OTHER_PROJECT_ID, "otlp_model_call", "ses-prompt", {
      model: "claude-sonnet-4-5",
      messages: [{ role: "user", content: PROMPT }],
      args_size_bytes: "large",
      error: PROMPT.toLowerCase(),
    });
    return { client, db };
  })();
  return database;
}

test("the stored demo reads back as the same totals, issues, error groups and sessions as the generator's own rows", async () => {
  const { db } = await seeded();
  // The page measures bursts against the time its rows cover.
  const built = analyzeProblems(generated, {
    windowMs: ANCHOR_MS - oldestAt,
    requireEvidence: true,
    ownedTools: null,
  });
  assert.ok(built.problems.length > 0 && built.errors.length > 0 && built.totals.costUsd !== null);
  // The outage is listed: as its own row, or told with its error when that is shown too.
  assert.ok(built.problems.some((problem) => (problem.incidents?.length ?? 0) > 0));

  const issues = await loadProblemsPage({ projectId: PROJECT_ID, query: MONTH, now: NOW }, db);
  assert.equal(issues.state, "ready");
  assert.equal(issues.capped, null);
  assert.deepEqual(issues.totals, built.totals);
  assert.deepEqual(
    issues,
    buildProblemsPage({ projectId: PROJECT_ID, query: MONTH, analysis: built }),
  );
  assert.equal(issues.list.rows.length, built.problems.length);

  for (const query of [
    { ...MONTH, sort: "sessions" },
    { ...MONTH, kind: "error_burst", sort: "times", dir: "asc" },
  ] satisfies ProblemsQuery[]) {
    assert.deepEqual(
      await readProblemsPage(db, { projectId: PROJECT_ID, query, now: NOW }),
      buildProblemsPage({ projectId: PROJECT_ID, query, analysis: built }),
    );
  }
});

test("the window cuts what is read, and only the detectors' events inside a session are", async () => {
  const { db } = await seeded();
  const everything = await readProblemEvents(db, PROJECT_ID, window(30));
  assert.equal(everything.truncated, false);
  assert.deepEqual(everything.rows, newestFirst);

  const week = await readProblemEvents(db, PROJECT_ID, window(7));
  const expected = newestFirst.filter((row) => row.at >= ANCHOR_MS - 7 * DAY);
  assert.ok(expected.length > 0 && expected.length < generated.length);
  assert.deepEqual(
    week.rows.map((row) => row.id),
    expected.map((row) => row.id),
  );

  // The window ends at now: a later look sees the same rows, an earlier one misses the newest.
  const before = await readProblemEvents(db, PROJECT_ID, {
    from: new Date(ANCHOR_MS - 30 * DAY),
    to: new Date(ANCHOR_MS - 3 * DAY),
  });
  assert.deepEqual(
    before.rows.map((row) => row.id),
    newestFirst.filter((row) => row.at <= ANCHOR_MS - 3 * DAY).map((row) => row.id),
  );

  const page = await readProblemsPage(db, {
    projectId: PROJECT_ID,
    query: DEFAULT_PROBLEMS_QUERY,
    now: NOW,
  });
  assert.deepEqual(
    page.totals,
    analyzeProblems(expected, {
      windowMs: ANCHOR_MS - expected.at(-1)!.at,
      requireEvidence: true,
      ownedTools: null,
    }).totals,
  );
  assert.ok(page.totals.sessions < demo.sessions.length);
});

test("the row limit keeps the newest rows and the page says the window was cut", async () => {
  const { db } = await seeded();
  const limit = 1_500;
  const cut = await readProblemEvents(db, PROJECT_ID, window(30), limit);
  assert.equal(cut.truncated, true);
  assert.deepEqual(
    cut.rows.map((row) => row.id),
    newestFirst.slice(0, limit).map((row) => row.id),
  );
  // Exactly as many rows as the limit is not a cut.
  assert.equal(
    (await readProblemEvents(db, PROJECT_ID, window(30), generated.length)).truncated,
    false,
  );

  const page = await readProblemsPage(db, {
    projectId: PROJECT_ID,
    query: MONTH,
    now: NOW,
    rowLimit: limit,
  });
  const since = newestFirst[limit - 1]!.at;
  assert.deepEqual(page.capped, { rowLimit: limit, since });
  assert.deepEqual(
    page.totals,
    analyzeProblems(newestFirst.slice(0, limit), {
      windowMs: ANCHOR_MS - since,
      requireEvidence: true,
      ownedTools: null,
    }).totals,
  );

  assert.equal(problemRowLimit({}), DEFAULT_PROBLEM_ROW_LIMIT);
  assert.equal(DEFAULT_PROBLEM_ROW_LIMIT, 120_000);
  assert.equal(problemRowLimit({ TRACE_PROBLEMS_ROW_LIMIT: "2500.9" }), 2_500);
  assert.equal(problemRowLimit({ TRACE_PROBLEMS_ROW_LIMIT: "-4" }), DEFAULT_PROBLEM_ROW_LIMIT);
});

test("another project reads its own rows only, and one with none is empty", async () => {
  const { db } = await seeded();
  const other = await readProblemEvents(db, OTHER_PROJECT_ID, window(30));
  const own = new Set([
    ...demo.events.slice(0, 40).map((event) => problemsDemoEventId(OTHER_PROJECT_ID, event.key)),
  ]);
  assert.equal(other.rows.length, 41);
  assert.equal(
    other.rows.filter((row) => !own.has(row.id)).length,
    1,
    "the model call written beside the demo's 40",
  );

  assert.deepEqual(await readProblemEvents(db, EMPTY_PROJECT_ID, window(90)), {
    rows: [],
    truncated: false,
  });
  const page = await loadProblemsPage(
    { projectId: EMPTY_PROJECT_ID, query: { ...MONTH, days: 90 }, now: NOW },
    db,
  );
  assert.equal(page.state, "empty");
  assert.deepEqual(page.counts, { issues: 0 });
});

test("the payload column is not selected: its fields are picked in the database", async () => {
  const { db } = await seeded();
  const query = problemEventsQuery(OTHER_PROJECT_ID, window(30), 100);
  // Every mention of the payload picks one field out of it.
  const text = new PgDialect().sqlToQuery(query).sql;
  assert.ok(text.includes("payload"));
  assert.doesNotMatch(text, /payload(?!->>?')/);
  assert.doesNotMatch(text, /select\s+\*|\.\*/);

  const raw = await db.execute<Record<string, unknown>>(query);
  assert.equal(raw.rows.length, 41);
  for (const row of raw.rows) {
    assert.deepEqual(Object.keys(row).sort(), [
      "arg_hash",
      "args_bytes",
      "at_ms",
      "cached_tokens",
      "cost_usd",
      "error",
      "finish_reason",
      "id",
      "input_tokens",
      "invocation_id",
      "model",
      "output_tokens",
      "requested_tool_id",
      "result_captured",
      "result_error",
      "segment",
      "session_id",
      "took_ms",
      "tool_id",
      "trace_id",
      "type",
    ]);
  }
  assert.ok(!JSON.stringify(raw.rows).includes(PROMPT));

  const { rows } = await readProblemEvents(db, OTHER_PROJECT_ID, window(30));
  const modelCall = rows.find((row) => row.sessionId === "ses-prompt")!;
  assert.equal(modelCall.model, "claude-sonnet-4-5");
  assert.equal(
    modelCall.error,
    PROMPT.toLowerCase(),
    "the payload's error stands in when the column is empty",
  );
  assert.equal(
    modelCall.argsBytes,
    null,
    "a size that is not a number reads as none, and does not fail the read",
  );
  assert.ok(rows.some((row) => typeof row.argsBytes === "number" && row.argsBytes > 0));
});

test("a failed read gives the unavailable state, never an empty project", async () => {
  const failing = {
    transaction: async () =>
      Promise.reject(new Error("canceling statement due to statement timeout")),
  } as unknown as BoundReadDb;
  const request = { projectId: PROJECT_ID, query: MONTH, now: NOW };
  await assert.rejects(loadProblemsPage(request, failing), /statement timeout/);

  const reported: string[] = [];
  const model = await loadOrFallback(
    {
      operation: "session_issues_page",
      distinctId: `project:${PROJECT_ID}`,
      fallback: unavailableProblemsPage(PROJECT_ID, MONTH),
      load: () => loadProblemsPage(request, failing),
    },
    {
      logError: (message) => void reported.push(message),
      reportServerException: async () => undefined,
    },
  );
  assert.equal(model.state, "unavailable");
  assert.notEqual(model.state, "empty");
  assert.deepEqual(model.query, MONTH);
  assert.deepEqual(model.list, { view: "issues", rows: [] });
  assert.deepEqual(reported, ["read degraded to fallback"]);
});

test("the Summary's block reads the page's own issues list, worst first, on the same window (RC-334)", async () => {
  const { db } = await seeded();
  const built = analyzeProblems(generated, {
    windowMs: ANCHOR_MS - oldestAt,
    requireEvidence: true,
    ownedTools: null,
  });
  const block = await loadSessionIssuesSummary(
    { projectId: PROJECT_ID, windowDays: 30, now: NOW },
    db,
  );
  assert.equal(block.windowDays, 30);
  assert.equal(block.readAt, ANCHOR_MS);
  assert.equal(block.href, `/project/${PROJECT_ID}/health/session-issues?days=30`);
  // The page's own reading, cut to the few causes of Fix these first.
  assert.deepEqual(
    block,
    sessionIssuesSummary(
      buildProblemsPage({ projectId: PROJECT_ID, query: MONTH, analysis: built }),
      ANCHOR_MS,
    ),
  );
  assert.equal(block.issueCount, built.problems.length);
  assert.ok(block.focus && block.top.length === block.focus.causes.length && block.top.length > 0);
  assert.deepEqual(
    block.top.map((row) => row.id),
    block.focus.causes.map((cause) => cause.problemId),
  );

  // A project with no session: an empty page on the default window's bare URL.
  const empty = await loadSessionIssuesSummary(
    { projectId: EMPTY_PROJECT_ID, windowDays: 7, now: NOW },
    db,
  );
  assert.equal(empty.href, `/project/${EMPTY_PROJECT_ID}/health/session-issues`);
  assert.deepEqual(
    { sessions: empty.sessions, issueCount: empty.issueCount, focus: empty.focus, top: empty.top },
    { sessions: 0, issueCount: 0, focus: null, top: [] },
  );
});

test("the Summary's block read fails as nothing to show, under the supplementary timeout (RC-394)", async () => {
  const timeouts: unknown[] = [];
  const failing = {
    transaction: async (run: (tx: unknown) => Promise<unknown>) =>
      run({
        execute: async (query: Parameters<PgDialect["sqlToQuery"]>[0]) => {
          timeouts.push(...new PgDialect().sqlToQuery(query).params);
          throw new Error("canceling statement due to statement timeout");
        },
      }),
  } as unknown as BoundReadDb;
  const request = { projectId: PROJECT_ID, windowDays: 30, now: NOW } as const;
  await assert.rejects(loadSessionIssuesSummary(request, failing), /statement timeout/);
  assert.deepEqual(
    timeouts,
    ["statement_timeout", String(supplementaryReadTimeoutMs())],
    "bounded by the supplementary read timeout",
  );

  const reported: string[] = [];
  const row = await loadOrFallback<SessionIssuesSummaryModel | null>(
    {
      operation: "agent_health_session_issues_row",
      distinctId: `project:${PROJECT_ID}`,
      fallback: null,
      load: () => loadSessionIssuesSummary(request, failing),
    },
    {
      logError: (message) => void reported.push(message),
      reportServerException: async () => undefined,
    },
  );
  assert.equal(row, null);
  assert.deepEqual(reported, ["read degraded to fallback"]);
});

test("one session's events and the window's tool medians read back as the window's own reading has them (RC-395)", async () => {
  const { db } = await seeded();
  const timelines = buildTimelines(generated);
  const busiest = [...timelines].sort((a, b) => b.steps.length - a.steps.length)[0]!;
  const own = newestFirst.filter((row) => row.sessionId === busiest.sessionId);
  const read = await readSessionProblemEvents(db, PROJECT_ID, busiest.sessionId, window(30));
  assert.equal(read.truncated, false);
  assert.deepEqual(read.rows, own);
  // Another project's session of the same name, and a window the session is not in, read nothing of it.
  assert.ok(
    (await readSessionProblemEvents(db, OTHER_PROJECT_ID, busiest.sessionId, window(30))).rows
      .length < own.length,
  );
  assert.deepEqual(
    (
      await readSessionProblemEvents(db, PROJECT_ID, busiest.sessionId, {
        from: new Date(ANCHOR_MS - 400 * DAY),
        to: new Date(ANCHOR_MS - 300 * DAY),
      })
    ).rows,
    [],
  );
  assert.equal(
    (await readSessionProblemEvents(db, PROJECT_ID, busiest.sessionId, window(30), 3)).truncated,
    own.length > 3,
  );

  // The aggregate is the same median the detectors take from the window's rows.
  const medians = toolMedians(timelines);
  assert.ok(medians.size > 0);
  const tools = [...new Set(generated.flatMap((row) => (row.toolId ? [row.toolId] : [])))];
  assert.deepEqual(
    [...(await readToolMedians(db, PROJECT_ID, tools, window(30)))].sort(),
    [...medians].sort(),
  );
  assert.deepEqual(await readToolMedians(db, PROJECT_ID, [], window(30)), new Map());
  assert.deepEqual(await readToolMedians(db, EMPTY_PROJECT_ID, tools, window(30)), new Map());
});

test("a session opened from an issue finds the same events the window's reading found in it, for every kind (RC-395)", async () => {
  const { db } = await seeded();
  const timelines = buildTimelines(generated);
  const instances = detectInstances(timelines);
  const turnsOf = (sessionId: string) => {
    const rows = generated.filter((row) => row.sessionId === sessionId);
    return {
      from: new Date(Math.min(...rows.map((row) => row.at)) - 3_600_000),
      to: new Date(Math.max(...rows.map((row) => row.at)) + 3_600_000),
    };
  };
  const marks = (sessionId: string, issueId: string) =>
    loadSessionIssue(
      { projectId: PROJECT_ID, sessionId, issueId, window: turnsOf(sessionId), days: 30, now: NOW },
      db,
    );

  // Every kind a session detector finds, slow calls by the window's medians included.
  const kinds = new Set(instances.map((instance) => instance.kind));
  for (const kind of [
    "retry_while_failing",
    "repeated_call",
    "slow_call",
    "large_arguments",
  ] as const)
    assert.ok(kinds.has(kind), `the demo plants ${kind}`);
  for (const kind of kinds) {
    const instance = instances.find((one) => one.kind === kind)!;
    const id = `${instance.kind}:${instance.subjectKey}`;
    const expected = [
      ...new Set(
        instances
          .filter(
            (one) => one.sessionId === instance.sessionId && `${one.kind}:${one.subjectKey}` === id,
          )
          .flatMap((one) => one.eventIds!),
      ),
    ];
    const found = await marks(instance.sessionId, id);
    assert.equal(found.state, "found", id);
    assert.ok(found.state === "found");
    assert.deepEqual(found.eventIds, expected, id);
    assert.ok(expected.length >= 1 && instance.eventIds!.includes(instance.eventId), id);
    assert.deepEqual(found.toolIds, instance.toolIds);
  }

  // An error: every failed call of that tool and cause in the session.
  const session = timelines.find(
    (timeline) => timeline.calls.filter((call) => call.outcome === "error").length >= 2,
  )!;
  const failed = session.calls.filter((call) => call.outcome === "error");
  const groupId = errorGroupId(failed[0]!.toolId, fingerprintError(failed[0]!.error));
  const error = await marks(session.sessionId, `error_group:${groupId}`);
  assert.ok(error.state === "found");
  assert.deepEqual(
    error.eventIds,
    failed
      .filter((call) => errorGroupId(call.toolId, fingerprintError(call.error)) === groupId)
      .map((call) => call.eventId),
  );

  // Not in this session, no such kind, and a session with no events in the window.
  const clean = timelines.find(
    (timeline) =>
      !instances.some((instance) => instance.sessionId === timeline.sessionId) &&
      timeline.calls.every((call) => call.outcome !== "error"),
  )!;
  assert.deepEqual(await marks(clean.sessionId, `error_group:${groupId}`), {
    state: "not_found",
    id: `error_group:${groupId}`,
    kind: "error_group",
  });
  assert.deepEqual(await marks(clean.sessionId, "nonsense"), {
    state: "not_found",
    id: "nonsense",
    kind: null,
  });

  // An issue read across sessions that no one session shows: the session whole, when it is one
  // of the stored issue's examples, and "not in this session" for any other.
  const other = timelines.find((timeline) => timeline.sessionId !== clean.sessionId)!;
  const [stored] = await db
    .insert(traceSessionIssues)
    .values({
      projectId: PROJECT_ID,
      kind: "time_limit_cut",
      subjectKey: "runs",
      severity: "medium",
      occurrences: 3,
      calls: 3,
      sessions: 1,
      toolMs: 0,
      argsBytes: 0,
      exampleSessionIds: [clean.sessionId],
      windowDays: 30,
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    })
    .returning({ id: traceSessionIssues.id });
  const example = await marks(clean.sessionId, "time_limit_cut:runs");
  assert.equal(example.state, "example");
  assert.ok(example.state === "example");
  assert.equal(example.kind, "time_limit_cut");
  assert.ok(example.steps.length >= 1);
  assert.deepEqual(await marks(other.sessionId, "time_limit_cut:runs"), {
    state: "not_found",
    id: "time_limit_cut:runs",
    kind: "time_limit_cut",
  });
  await db.delete(traceSessionIssues).where(eq(traceSessionIssues.id, stored!.id));
  assert.deepEqual(
    await readSessionIssue(db, {
      projectId: EMPTY_PROJECT_ID,
      sessionId: clean.sessionId,
      issueId: "repeated_call:x",
      window: turnsOf(clean.sessionId),
      days: 30,
      now: NOW,
    }),
    { state: "not_found", id: "repeated_call:x", kind: "repeated_call" },
  );
});

test("a failed read of a session's events marks nothing and is not 'not in this session' (RC-395)", async () => {
  const failing = {
    transaction: async () =>
      Promise.reject(new Error("canceling statement due to statement timeout")),
  } as unknown as BoundReadDb;
  const request = {
    projectId: PROJECT_ID,
    sessionId: "ses-1",
    issueId: "repeated_call:list",
    window: window(1),
    days: 7,
    now: NOW,
  };
  await assert.rejects(loadSessionIssue(request, failing), /statement timeout/);
  const reported: string[] = [];
  const marks = await loadOrFallback<SessionIssueMarks>(
    {
      operation: "session_issue_marks",
      distinctId: `project:${PROJECT_ID}`,
      fallback: unavailableSessionIssue(request.issueId),
      load: () => loadSessionIssue(request, failing),
    },
    {
      logError: (message) => void reported.push(message),
      reportServerException: async () => undefined,
    },
  );
  assert.deepEqual(marks, {
    state: "unavailable",
    id: "repeated_call:list",
    kind: "repeated_call",
  });
  assert.deepEqual(reported, ["read degraded to fallback"]);
});

// Opened in `before`, so the tests share it: a database a test opens is given back when that test ends.
test.before(() => seeded());

test.after(async () => {
  if (database) await (await database).client.close();
});
