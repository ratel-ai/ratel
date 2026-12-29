import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool, type PoolClient } from "pg";
import { replaceProject } from "@/lib/console/seed/replace-project";
import { runMigrations } from "@/lib/platform/db/migrate";
import { guardProjectTransactions, withProjectWrites } from "@/lib/platform/db/project-writes";
import * as schema from "@/lib/platform/db/tables";
import { replaceTaskOutcomes } from "@/lib/readings/trace-signals/outcomes/run-queries";

/**
 * The demo seed replaces its project (delete, cascade, insert) while the worker still writes
 * rows for it. Seen on CI (PR #825, `platform-quick-start`): the worker deleted a session's
 * task rows, the seed deleted the project and waited on those rows in the cascade, and the
 * worker's insert then waited on the project row for its foreign key: a deadlock. A job's
 * transaction takes the project row first, so the two wait in one order.
 *
 * Transactions that overlap need connections of their own, which PGlite does not have. With
 * TEST_POSTGRES_URL (a server where a database may be created) this runs on a database of its own.
 */
const server = process.env.TEST_POSTGRES_URL;
const DATABASE = `ratel_replace_project_${process.pid}`;
const ORG = "22222222-2222-4222-8222-222222222222";
const SLUG = "site-copilot";
const SESSION = "session-1";

let workerPool: Pool;
let seedPool: Pool;
/** Set while a test holds the worker before its insert of task rows. */
let holdInsert: { reached: () => void; gate: Promise<void> } | undefined;

before(async () => {
  if (!server) return;
  await asAdmin(`create database ${DATABASE}`);
  const url = new URL(server);
  url.pathname = `/${DATABASE}`;
  await runMigrations({ url: url.href, sslMode: "disable" });
  workerPool = new Pool({ connectionString: url.href, max: 4 });
  workerPool.on("connect", (client) => holdBeforeTaskInsert(client));
  seedPool = new Pool({ connectionString: url.href, max: 4 });
});

after(async () => {
  if (!server) return;
  await workerPool.end();
  await seedPool.end();
  await asAdmin(`drop database ${DATABASE}`);
});

test("the seed replaces a project while a job rewrites its task rows: both finish, no deadlock", {
  skip: !server,
}, async () => {
  const seedDb = drizzle(seedPool, { schema });
  const workerDb = guardProjectTransactions(drizzle(workerPool, { schema }));
  const { id: projectId } = await replaceProject(seedDb, {
    organizationId: ORG,
    slug: SLUG,
    name: "Site Copilot",
    isDemo: true,
  });
  await seedPool.query(
    `insert into trace_task_outcomes (project_id, task_id, session_id, turn_ids, started_at, ended_at,
       goal_source, tier, result, result_source, rule_version)
     values ($1, gen_random_uuid(), $2, '{}', now(), now(), 'user', 'rule', 'done', 'rule', 999)`,
    [projectId, SESSION],
  );

  let reached!: () => void;
  const atInsert = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let open!: () => void;
  holdInsert = {
    reached,
    gate: new Promise<void>((resolve) => {
      open = resolve;
    }),
  };

  // The job: deletes the session's rows (they stay locked), then waits before its insert.
  const job = withProjectWrites(projectId, () =>
    replaceTaskOutcomes(projectId, [SESSION], [taskRow()], new Date(), workerDb),
  );
  let seed: Promise<unknown> = Promise.resolve();
  try {
    // A job that ends before its insert fails the test here, rather than leave it waiting.
    const endedEarly = job.then(() => assert.fail("the job never reached its insert"));
    endedEarly.catch(() => {}); // Rejects later on the good path too, when the job ends.
    await Promise.race([atInsert, endedEarly]);
    // The seed: deletes the project, so its cascade meets the job's rows, then creates it again.
    seed = replaceProject(seedDb, {
      organizationId: ORG,
      slug: SLUG,
      name: "Site Copilot",
      isDemo: true,
    });
    await waitUntilALockWaits(`delete from "projects"%`);
  } finally {
    open();
    holdInsert = undefined;
  }

  const [jobOutcome, seedOutcome] = await Promise.allSettled([job, seed]);
  assert.equal(jobOutcome.status, "fulfilled", reasonOf(jobOutcome));
  assert.equal(seedOutcome.status, "fulfilled", reasonOf(seedOutcome));
  // The seed went second: its new project starts from nothing.
  const { rows } = await seedPool.query(
    "select count(*)::int as n from trace_task_outcomes where project_id = $1",
    [projectId],
  );
  assert.equal(rows[0].n, 0);
});

function taskRow() {
  const at = new Date();
  return {
    taskId: "33333333-3333-4333-8333-333333333333",
    sessionId: SESSION,
    turnIds: [],
    startedAt: at,
    endedAt: at,
    goalSource: "user",
    tier: "rule",
    result: "done",
    reason: null,
    cause: null,
    checked: false,
    resultSource: "rule",
    answer: null,
    answerProbability: null,
    costUsd: null,
    tokens: null,
    priced: null,
  } as Parameters<typeof replaceTaskOutcomes>[2][number];
}

/** Holds the worker's insert of task rows while `holdInsert` is set, after it says so. */
function holdBeforeTaskInsert(client: PoolClient): void {
  const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
  (client as { query: unknown }).query = async (...args: unknown[]) => {
    const text = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string }).text;
    const hold = holdInsert;
    if (hold && text?.startsWith(`insert into "trace_task_outcomes"`)) {
      hold.reached();
      await hold.gate;
    }
    return query(...args);
  };
}

/** Polls until a statement like `pattern` waits on a lock: the seed is blocked behind the job. */
async function waitUntilALockWaits(pattern: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const { rows } = await seedPool.query(
      `select count(*)::int as n from pg_stat_activity
        where datname = $1 and wait_event_type = 'Lock' and query like $2`,
      [DATABASE, pattern],
    );
    if (rows[0].n > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`no statement like ${pattern} waited on a lock`);
}

function reasonOf(outcome: PromiseSettledResult<unknown>): string | undefined {
  return outcome.status === "rejected"
    ? String(outcome.reason?.cause ?? outcome.reason)
    : undefined;
}

async function asAdmin(statement: string): Promise<void> {
  const client = new Client({ connectionString: server });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}
