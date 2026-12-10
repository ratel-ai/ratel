import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { buildProblemsDemo } from "@/lib/console/seed/problems-demo";
import { insertProblemsDemo } from "@/lib/console/seed/problems-demo-store";
import type { ClosedQuestionClient } from "@/lib/contracts/closed-questions";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import {
  type Db,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { liveArchiveDeps, setIssueArchived } from "@/lib/views/fixes/archive";
import { oneListPareto, oneListRows } from "../session-issues/one-list";
import { readProblemsPage } from "../session-issues/page-load";
import { DEFAULT_PROBLEMS_QUERY, type ProblemsQuery } from "../session-issues/paths";
import { writeSessionIssues } from "../session-issues/store";
import { setSessionIssueArchivedBySubject } from "../session-issues/stored";
import { judgeSessionIssuesJob } from "./job";
import { MODEL_READ_KIND, READ_QUESTIONS } from "./read-questions";
import { listReadRuns, READ_MAX_ASKS, READ_MAX_RUNS } from "./reads";

/**
 * The reads of runs (RC-2069) over the session issues demo, with a fake question engine: behind
 * `sessionIssueReads` and the project's content rule, failed runs first, under the cap, answers
 * cached, a question stored only past both bounds, listed from storage outside the Pareto, and
 * archived and put back like any stored issue. No live model is called.
 */

const HOUR = 3_600_000;
const ANCHOR_MS = Date.UTC(2026, 10, 9, 12);
const NOW = new Date(ANCHOR_MS + HOUR);
const QUERY: ProblemsQuery = { ...DEFAULT_PROBLEMS_QUERY, days: 7 };
const ORG = { id: "22222222-2222-4222-8222-222222222222" };
const [DONE, IGNORED] = READ_QUESTIONS;

const opened: PGlite[] = [];
after(async () => {
  for (const client of opened) await client.close();
});

async function seeded(): Promise<{ client: PGlite; db: Db }> {
  const { client, db } = await setupDb();
  opened.push(client);
  await insertProblemsDemo(client, PROJECT_ID, buildProblemsDemo({ anchorMs: ANCHOR_MS }).events);
  return { client, db };
}

/**
 * A question engine: "said done after a failure" is yes for every run with a failed call, "ignored
 * the request" for two runs only (below 5 sessions), the rest no. It counts what it is asked.
 */
function engine() {
  let asks = 0;
  let calls = 0;
  let ignored = 0;
  const firstContents: string[] = [];
  const client: ClosedQuestionClient = {
    model: "fake-engine",
    async decide() {
      throw new Error("the reads ask in batches");
    },
    async decideBatch(requests) {
      calls += 1;
      return {
        answers: requests.map((request) => {
          if (firstContents.length < 3) firstContents.push(request.content);
          return request.questions.map((question) => {
            asks += 1;
            const failed = request.content.includes('"outcome":"error"');
            let answer: "yes" | "no" = "no";
            if (question.id.endsWith(DONE!.id) && failed) answer = "yes";
            if (question.id.endsWith(IGNORED!.id) && ignored < 2) {
              ignored += 1;
              answer = "yes";
            }
            return { id: question.id, answer, probability: 0.9, reasoned: false };
          });
        }),
        inputTokens: 100 * requests.length,
        outputTokens: 0,
      };
    },
  };
  return { client, asks: () => asks, calls: () => calls, firstContents };
}

const runJob = (
  db: Db,
  client: ClosedQuestionClient,
  over: { reads?: boolean; content?: boolean } = {},
) =>
  judgeSessionIssuesJob(PROJECT_ID, {
    db,
    now: () => NOW,
    organization: async () => ORG,
    // The judge itself is off: only the reads run.
    enabled: async () => false,
    readsEnabled: async () => over.reads ?? true,
    allowContent: async () => over.content ?? true,
    readQuestions: client,
    model: null,
  });

const readRows = async (client: PGlite) =>
  (
    await client.query<{ subject_key: string; status: string; metrics: Record<string, unknown> }>(
      `select subject_key, status, metrics from trace_session_issues where kind = '${MODEL_READ_KIND}' order by subject_key`,
    )
  ).rows;

test("with the switch off, or content not allowed, nothing is asked and nothing is stored", async () => {
  const { client, db } = await seeded();
  for (const over of [{ reads: false }, { content: false }]) {
    const fake = engine();
    const result = await runJob(db, fake.client, over);
    assert.equal(result.reads, undefined);
    assert.equal(fake.calls(), 0);
  }
  assert.deepEqual(await readRows(client), []);
});

test("failed runs come first, the asks stay under the cap, and a question passes only past both bounds", async () => {
  const { client, db } = await seeded();
  const window = { from: new Date(NOW.getTime() - 7 * 24 * HOUR), to: NOW };
  const all = await listReadRuns(db as unknown as BoundReadDb, PROJECT_ID, window, 500);
  const firstPlain = all.findIndex((run) => !run.flagged);
  assert.ok(firstPlain > 0, "the demo has failed runs");
  assert.ok(
    all.slice(firstPlain).every((run) => !run.flagged),
    "every failed or unanswered run before the sample",
  );
  assert.ok(all.length > READ_MAX_RUNS, "more runs than one read takes");

  const fake = engine();
  const result = await runJob(db, fake.client);
  assert.equal(result.reads?.status, "read");
  assert.equal(result.reads?.runs, READ_MAX_RUNS);
  assert.ok(fake.asks() <= READ_MAX_ASKS, `${fake.asks()} asks`);
  assert.equal(result.reads?.flagged, Math.min(firstPlain, READ_MAX_RUNS));
  assert.match(fake.firstContents[0]!, /"outcome":"error"/, "a failed run is read first");

  const rows = await readRows(client);
  assert.deepEqual(
    rows.map((row) => row.subject_key),
    [DONE!.id],
    "two yes answers are below 5 sessions",
  );
  const yes = Number(rows[0]!.metrics.readYes);
  const asked = Number(rows[0]!.metrics.readAsked);
  assert.ok(yes >= 5 && yes / asked >= 0.05);
  assert.equal(rows[0]!.metrics.group, "errors");

  // A second run asks nothing again: every answer is in the cache.
  const again = engine();
  const second = await runJob(db, again.client);
  assert.equal(again.calls(), 0);
  assert.equal(second.reads?.fresh, 0);
  assert.ok((second.reads?.cached ?? 0) > 0);

  // A rule's write never resolves a row a model read.
  for (let i = 0; i < 3; i++)
    await writeSessionIssues(
      {
        projectId: PROJECT_ID,
        runId: randomUUID(),
        window: { start: window.from, end: NOW },
        windowDays: 7,
        now: NOW,
      },
      [],
      false,
      db,
    );
  assert.equal((await readRows(client))[0]!.status, "open");
});

test("the row is listed from storage at Hypothesis outside the Pareto, and archived and put back", async () => {
  const { db } = await seeded();
  await runJob(db, engine().client);
  const read = (archive: boolean, reads = true) =>
    readProblemsPage(db as unknown as BoundReadDb, {
      projectId: PROJECT_ID,
      query: QUERY,
      now: NOW,
      reads,
      ...(archive ? { archive } : {}),
    });

  const off = await read(false, false);
  assert.equal(off.reads, undefined);

  const page = await read(true);
  const [row] = page.reads ?? [];
  assert.equal(row?.id, `${MODEL_READ_KIND}:${DONE!.id}`);
  assert.equal(row?.statement, DONE!.statement);
  assert.ok((row?.sessionIds.length ?? 0) > 0, "it opens its sessions");
  // Outside the list the Pareto counts.
  const pareto = oneListPareto(oneListRows(page, null));
  assert.ok(![...pareto.shares.keys()].includes(row!.id));
  assert.equal(page.counts.issues, off.counts.issues);
  // A group filter leaves it out when it is not its group.
  const latency = await readProblemsPage(db as unknown as BoundReadDb, {
    projectId: PROJECT_ID,
    query: { ...QUERY, group: "latency" },
    now: NOW,
    reads: true,
  });
  assert.deepEqual(latency.reads, []);

  const deps = {
    ...liveArchiveDeps(),
    setSessionIssueArchivedBySubject: (
      ...args: Parameters<typeof setSessionIssueArchivedBySubject>
    ) => setSessionIssueArchivedBySubject(args[0], args[1], args[2], args[3], args[4], db),
  };
  const ref = { kind: "session_issue" as const, issueKind: MODEL_READ_KIND, subjectKey: DONE!.id };
  const archived = await setIssueArchived(
    { projectId: PROJECT_ID, ref, archived: true, enabled: true, by: "user_1", now: NOW },
    deps,
  );
  assert.equal(archived.ok, true, JSON.stringify(archived));
  const out = await read(true);
  assert.deepEqual(out.reads, []);
  assert.deepEqual(
    out.archivedReads?.map((one) => one.id),
    [row!.id],
  );
  const back = await setIssueArchived(
    { projectId: PROJECT_ID, ref, archived: false, enabled: true, by: "user_1", now: NOW },
    deps,
  );
  assert.equal(back.ok, true);
  assert.deepEqual(
    (await read(true)).reads?.map((one) => one.id),
    [row!.id],
  );
  // An unknown question is refused.
  const unknown = await setIssueArchived(
    {
      projectId: PROJECT_ID,
      ref: { ...ref, subjectKey: "not_a_question" },
      archived: true,
      enabled: true,
      by: "user_1",
      now: NOW,
    },
    deps,
  );
  assert.equal(unknown.ok, false);
});
