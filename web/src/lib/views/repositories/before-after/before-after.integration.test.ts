import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, test } from "node:test";
import { createDrizzleCaseStore } from "@/lib/views/evals/adapters/drizzle-case-store";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "@/lib/views/evals/adapters/drizzle-eval-store";
import { createDrizzleExperimentStore } from "@/lib/views/evals/adapters/drizzle-experiment-store";
import type { ExperimentDeps } from "@/lib/views/evals/experiments";
import {
  content,
  createEvalsDb,
  fakeLibrary,
  fakeTraceSource,
  ORGANIZATION_ID,
  PROJECT_ID,
  seedEval,
} from "@/lib/views/evals/tests/support";
import type { SandboxVersionSummary } from "@/lib/views/sandboxes";
import { FakeGitHubApp } from "../github/fake";
import { recordPush } from "../push";
import { receiveWebhook } from "../receive";
import * as store from "../store";
import { type BeforeAfterDeps, runBeforeAfter, versionToWaitFor } from "./check";
import { advanceChecks } from "./drain";
import { compareRun, evalRuns, evalTargets } from "./evals";
import { diffOf } from "./fakes";
import { postComment } from "./post";
import {
  agentFacts,
  checkStore,
  commitFacts,
  queueBeforeAfter,
  resumeWaitingChecks,
} from "./store";

// From a signed `pull_request` delivery to a `done` check with both runs, on a migrated database:
// the real check, commit, job and experiment stores, with fake sandboxes that never run a trial.
const SECRET = "test-webhook-secret";
const SANDBOX = "55555555-5555-4555-8555-555555555555";
const V_BASE = "66666666-6666-4666-8666-666666666661";
const V_HEAD = "66666666-6666-4666-8666-666666666662";
const V_NEXT = "66666666-6666-4666-8666-666666666663";
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const REPOSITORY = { id: 4242, full_name: "acme/support-agent" };

let client: Awaited<ReturnType<typeof createEvalsDb>>["client"];
// biome-ignore lint/suspicious/noExplicitAny: the drizzle database of `createEvalsDb`
let db: any;
const ready = new Set<string>([V_BASE]);
/** The tools that each version declares. */
const headTools = ["refund_order"];
const github = new FakeGitHubApp().addRepository(77, {
  id: 4242,
  fullName: "acme/support-agent",
  defaultBranch: "main",
  private: true,
  commits: {},
});
/** What a row of the dataset holds: it must never reach the PR comment. */
const ROW_TEXT = "refund card 4242 for Jane Roe";

const post = (checkId: string) =>
  postComment(checkId, {
    app: github,
    link: (projectId, repositoryId) => deps().link(projectId, repositoryId),
    checks: checkStore(db),
    compare: compareRun(experiments()),
    links: { origin: "https://app.ratel.sh" },
  });

const comments = (pullRequest: number) =>
  (github.comments.get("acme/support-agent") ?? []).filter((c) => c.issueNumber === pullRequest);

function summary(id: string): SandboxVersionSummary {
  return {
    id,
    projectId: PROJECT_ID,
    sandboxId: SANDBOX,
    name: "support",
    git: null,
    status: ready.has(id) ? "ready" : "preparing",
    createdAt: new Date(),
    tools: headTools.map((name) => ({ name, sideEffect: true })),
    params: [
      {
        name: "model",
        type: "enum",
        default: "small",
        description: null,
        options: ["small", "large"],
      },
    ],
  } as SandboxVersionSummary;
}

function experiments(): ExperimentDeps {
  return {
    cases: createDrizzleCaseStore(db),
    evals: createDrizzleEvalStore(db),
    datasets: createDrizzleDatasetStore(db),
    traces: fakeTraceSource(),
    library: fakeLibrary(),
    experiments: createDrizzleExperimentStore(db),
    sandboxes: {
      enabled: async () => true,
      listVersions: async () => [summary(V_HEAD), summary(V_BASE)],
      getVersion: async (_, id) => ([V_BASE, V_HEAD].includes(id) ? summary(id) : null),
      startRun: async () => {
        throw new Error("no trial starts in this test");
      },
      getRun: async () => null,
    },
    judge: {} as ExperimentDeps["judge"],
    now: () => new Date(),
  };
}

const runs = () =>
  evalRuns(experiments(), {
    organizationOf: async () => ORGANIZATION_ID,
    mayCopyContent: async () => true,
  });

function deps(): BeforeAfterDeps {
  return {
    link: async (projectId, repositoryId) =>
      (await store.listRepositoryLinks(projectId, db)).find(
        (one) => one.repositoryId === repositoryId,
      ) ?? null,
    app: null,
    checks: checkStore(db),
    commits: commitFacts(db),
    versions: {
      get: async (_, id) => {
        const one = summary(id);
        return {
          id,
          sandbox: one.name,
          status: one.status,
          tools: one.tools.map((t) => t.name),
        };
      },
    },
    evals: { targets: (projectId) => evalTargets(projectId, experiments()) },
    agents: agentFacts(db),
    classify: async () => null,
    runs: runs(),
    post,
    now: () => new Date(),
  };
}

function drain(now = new Date()) {
  return advanceChecks({
    checks: checkStore(db),
    runs: runs(),
    headVersion: (check) => versionToWaitFor(check, deps()),
    queue: (check) => queueBeforeAfter(check, db, { replace: false }),
    post,
    now: () => now,
  });
}

before(async () => {
  ({ client, db } = await createEvalsDb());
  await client.exec(`
    insert into sandboxes (id, project_id, name) values ('${SANDBOX}', '${PROJECT_ID}', 'support');
    insert into sandbox_versions (id, project_id, sandbox_id, bundle_sha256, bundle_bytes, config, status)
      values ('${V_BASE}', '${PROJECT_ID}', '${SANDBOX}', '${"0".repeat(64)}', 1, '{}', 'ready'),
             ('${V_HEAD}', '${PROJECT_ID}', '${SANDBOX}', '${"1".repeat(64)}', 1, '{}', 'uploading'),
             ('${V_NEXT}', '${PROJECT_ID}', '${SANDBOX}', '${"2".repeat(64)}', 1, '{}', 'uploading');
    insert into code_agents (project_id, repository_id, folder, language, name, entry_point,
        framework, model, tools, detected_at_sha, status)
      values ('${PROJECT_ID}', ${REPOSITORY.id}, '', 'python', 'Support agent', 'agent.py',
        'openai-agents', 'gpt-4o', '[{"name":"refund_order","description":null,"schema":{},"kind":"tool"}]',
        '${BASE}', 'detected'),
             ('${PROJECT_ID}', ${REPOSITORY.id}, 'old', 'python', 'Gone agent', 'old/agent.py',
        'openai-agents', null, '[]', '${BASE}', 'missing');
  `);
  await store.linkRepository(
    {
      projectId: PROJECT_ID,
      repositoryId: REPOSITORY.id,
      fullName: REPOSITORY.full_name,
      installationId: 77,
      defaultBranch: "main",
      linkedBy: "user_1",
    },
    db,
  );
  // The base commit was pushed from CI on the default branch: its version is ready.
  await store.recordPushedCommit(
    {
      projectId: PROJECT_ID,
      repositoryId: REPOSITORY.id,
      sha: BASE,
      baseSha: null,
      branch: "main",
      pullRequest: null,
      title: "Base",
      author: null,
      sandboxVersionId: V_BASE,
      diff: null,
      diffTruncated: false,
    },
    db,
  );
  const refunds = await seedEval(db);
  await seedEval(db, { name: "Greeting", content: { scorers: [] } });
  const cases = createDrizzleCaseStore(db);
  await cases.create({
    projectId: PROJECT_ID,
    evalId: refunds.id,
    name: "a",
    labels: [],
    content: content({ input: { message: ROW_TEXT } }),
    createdBy: "user_1",
  });
});

after(async () => {
  await client.close();
});

function deliver(payload: unknown) {
  const body = JSON.stringify(payload);
  return receiveWebhook(
    {
      event: "pull_request",
      signature: `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`,
      body,
    },
    {
      secret: SECRET,
      linksForRepository: (id) => store.linksForRepository(id, db),
      recordCommit: (input) => store.recordCommit(input, db),
      queueBeforeAfter: (input) => queueBeforeAfter(input, db),
    },
  );
}

const jobsOf = async () =>
  (
    await client.query<{ id: string; status: string; payload: unknown }>(
      "select id, status, payload from jobs where kind = 'repository_before_after' order by created_at, id",
    )
  ).rows;

/** The runner's side: takes the queued job and runs it. */
async function runQueued() {
  const [job] = (await jobsOf()).filter((one) => one.status === "queued");
  assert.ok(job, "a job waits");
  await client.query("update jobs set status = 'done' where id = $1", [job.id]);
  return runBeforeAfter(PROJECT_ID, job.payload, deps());
}

test("a pull request goes from the webhook to done with a run before and after", async () => {
  const delivered = await deliver({
    action: "opened",
    number: 12,
    repository: REPOSITORY,
    installation: { id: 77 },
    pull_request: {
      title: "Refund once",
      user: { login: "octo" },
      head: { sha: HEAD, ref: "fix/refund", repo: { id: REPOSITORY.id } },
      base: { sha: BASE, ref: "main", repo: { id: REPOSITORY.id } },
    },
  });
  assert.equal(delivered.status, 202);
  assert.equal((await jobsOf()).length, 1);

  // No version of the head commit yet: the check waits for its image.
  const waiting = await runQueued();
  assert.ok("state" in waiting);
  assert.equal(waiting.state, "waiting_image");
  // Its change is not known yet, so Ratel cannot say that it changes an agent: no comment.
  assert.equal(comments(12).length, 0);

  // CI pushes the head commit: the waiting check is queued again.
  await recordPush(
    {
      projectId: PROJECT_ID,
      versionId: V_HEAD,
      git: {
        commit: HEAD,
        dirty: false,
        repository: { id: REPOSITORY.id, fullName: REPOSITORY.full_name },
        branch: "fix/refund",
        pullRequest: 12,
        baseCommit: BASE,
        diff: diffOf("tools/refund_order.py"),
      },
    },
    {
      recordPushedCommit: (row) => store.recordPushedCommit(row, db),
      resumeChecks: (input) => resumeWaitingChecks(input, db),
    },
  );
  assert.equal((await jobsOf()).filter((one) => one.status === "queued").length, 1);

  // Its image is still building: the job leaves it waiting, and the drain step queues it once
  // the version is ready.
  const building = await runQueued();
  assert.ok("state" in building);
  assert.equal(building.state, "waiting_image");
  // The pushed diff changes the agent's tool: the comment names it, from the code_agents row.
  assert.equal(comments(12).length, 1);
  assert.match(comments(12)[0].body, /\*\*Support agent\*\* \(repo root\)/);
  assert.match(comments(12)[0].body, /tool `refund_order`/);
  assert.doesNotMatch(comments(12)[0].body, /Gone agent/);
  assert.match(comments(12)[0].body, /Ratel prepares the image of `aaaaaaa`/);
  assert.deepEqual(await drain(), { timedOut: 0, requeued: 0, done: 0, failed: 0 });
  ready.add(V_HEAD);
  assert.deepEqual(await drain(), { timedOut: 0, requeued: 1, done: 0, failed: 0 });

  const started = await runQueued();
  assert.ok("state" in started);
  assert.equal(started.state, "running");

  const [check] = (
    await client.query<{
      state: string;
      before_version_id: string;
      after_version_id: string;
      runs: Array<{ eval: string; before: string; after: string; reused: boolean; error: null }>;
      selection: { mode: string; evals: Array<{ name: string; reasons: string[] }> };
    }>("select * from pull_request_checks")
  ).rows;
  assert.equal(check.before_version_id, V_BASE);
  assert.equal(check.after_version_id, V_HEAD);
  // The change touches `refund_order`: only the eval that checks it runs.
  assert.equal(check.selection.mode, "some");
  assert.deepEqual(
    check.runs.map((run) => [run.eval, run.reused, run.error]),
    [["Refunds", false, null]],
  );
  assert.match(check.selection.evals[0].reasons.join(" "), /refund_order/);
  const [run] = check.runs;
  const store_ = createDrizzleExperimentStore(db);
  const beforeRun = await store_.get(PROJECT_ID, run.before);
  const afterRun = await store_.get(PROJECT_ID, run.after);
  assert.equal(beforeRun?.sandboxVersionId, V_BASE);
  assert.equal(afterRun?.sandboxVersionId, V_HEAD);
  assert.equal(beforeRun?.evalId, afterRun?.evalId);

  // Both runs end: the drain step closes the check.
  assert.deepEqual(await drain(), { timedOut: 0, requeued: 0, done: 0, failed: 0 });
  // The sandbox ran each trial: they are done.
  for (const [id, cost, ms] of [
    [run.before, 0.032, 4_200],
    [run.after, 0.045, 3_900],
  ]) {
    await client.query(
      "update eval_trials set state = 'done', result = 'pass', cost_usd = $2, duration_ms = $3 where experiment_id = $1",
      [id, cost, ms],
    );
  }
  await store_.close(run.before, new Date());
  assert.equal((await drain()).done, 0, "the run on the new version still runs");
  await store_.close(run.after, new Date());
  assert.deepEqual(await drain(), { timedOut: 0, requeued: 0, done: 1, failed: 0 });
  const [closed] = (
    await client.query<{ state: string; runs: unknown[] }>(
      "select state, runs from pull_request_checks",
    )
  ).rows;
  assert.equal(closed.state, "done");
  assert.deepEqual(
    closed.runs.map((one) => {
      const { before, after } = one as { before: string; after: string };
      return [before, after];
    }),
    [[run.before, run.after]],
  );

  // One comment, rewritten at each state: now the verdict, with case names and scores only.
  assert.equal(comments(12).length, 1);
  const [done] = comments(12);
  assert.match(done.body, new RegExp(`^<!-- ratel:before-after:${PROJECT_ID} -->`));
  assert.match(done.body, /\*\*Verdict: /);
  assert.ok(done.body.includes("| $0.032 → $0.045 (+41%) | 4.2 s → 3.9 s (−7%) |"), done.body);
  assert.ok(
    done.body.includes(
      `/project/${PROJECT_ID}/evals/${afterRun?.evalId}/runs/${run.after}?against=${run.before}`,
    ),
  );
  assert.ok(!done.body.includes(ROW_TEXT));
  assert.ok(!done.body.includes("4242 for"));

  // A second commit of the pull request that changes the agent updates the same comment.
  const synchronize = async (sha: string, diff: string) => {
    await store.recordPushedCommit(
      {
        projectId: PROJECT_ID,
        repositoryId: REPOSITORY.id,
        sha,
        baseSha: BASE,
        branch: "fix/refund",
        pullRequest: 12,
        title: "Refund once",
        author: null,
        // Its image is still building.
        sandboxVersionId: V_NEXT,
        diff,
        diffTruncated: false,
      },
      db,
    );
    await deliver({
      action: "synchronize",
      number: 12,
      repository: REPOSITORY,
      installation: { id: 77 },
      pull_request: {
        title: "Refund once",
        user: { login: "octo" },
        head: { sha, ref: "fix/refund", repo: { id: REPOSITORY.id } },
        base: { sha: BASE, ref: "main", repo: { id: REPOSITORY.id } },
      },
    });
    await runQueued();
  };
  await synchronize("d".repeat(40), diffOf("agent.py"));
  assert.equal(comments(12).length, 1);
  assert.equal(comments(12)[0].id, done.id);
  assert.match(comments(12)[0].body, /Ratel prepares the image of `ddddddd`/);
  assert.match(comments(12)[0].body, /code in `agent.py`/);

  // A third commit that only changes docs has nothing to write: the comment of the second one ends.
  await synchronize("e".repeat(40), diffOf("README.md"));
  assert.equal(comments(12).length, 1);
  assert.match(comments(12)[0].body, /### Ratel · `ddddddd`/);
  assert.match(comments(12)[0].body, /Skipped: a newer commit \(eeeeeee\) supersedes it\./);
});

test("a check that waits past wait_until is timed out by the drain step", async () => {
  const head = "c".repeat(40);
  await deliver({
    action: "opened",
    number: 13,
    repository: REPOSITORY,
    installation: { id: 77 },
    pull_request: {
      title: "No CI",
      user: { login: "octo" },
      head: { sha: head, ref: "no-ci", repo: { id: REPOSITORY.id } },
      base: { sha: BASE, ref: "main", repo: { id: REPOSITORY.id } },
    },
  });
  const waiting = await runQueued();
  assert.ok("state" in waiting);
  assert.equal(waiting.state, "waiting_image");
  await drain(new Date(Date.now() + 31 * 60_000));
  const [row] = (
    await client.query<{ state: string; reason: string }>(
      "select state, reason from pull_request_checks where pull_request = 13",
    )
  ).rows;
  assert.equal(row.state, "timed_out");
  assert.equal(
    row.reason,
    "no image of ccccccc arrived in 30 minutes. This is normal when your CI sends images only for some files. The evals start if one arrives while this is the newest commit",
  );
});

test("a check whose image has no eval to run ends its comment with the reason", async () => {
  await client.exec("update jobs set status = 'done' where status = 'queued'");
  // Ratel found no agent, and only the image names the tool that the change touches.
  await client.exec("update code_agents set status = 'missing'");
  ready.delete(V_HEAD);
  headTools.push("send_email");
  const head = "f".repeat(40);
  await deliver({
    action: "opened",
    number: 14,
    repository: REPOSITORY,
    installation: { id: 77 },
    pull_request: {
      title: "Send email",
      user: { login: "octo" },
      head: { sha: head, ref: "fix/email", repo: { id: REPOSITORY.id } },
      base: { sha: BASE, ref: "main", repo: { id: REPOSITORY.id } },
    },
  });
  await runQueued();
  assert.equal(comments(14).length, 0, "no image yet");
  await recordPush(
    {
      projectId: PROJECT_ID,
      versionId: V_HEAD,
      git: {
        commit: head,
        dirty: false,
        repository: { id: REPOSITORY.id, fullName: REPOSITORY.full_name },
        branch: "fix/email",
        pullRequest: 14,
        baseCommit: BASE,
        diff: diffOf("tools/send_email.py"),
      },
    },
    {
      recordPushedCommit: (row) => store.recordPushedCommit(row, db),
      resumeChecks: (input) => resumeWaitingChecks(input, db),
    },
  );
  await runQueued();
  assert.match(comments(14)[0].body, /Ratel prepares the image of `fffffff`/);
  ready.add(V_HEAD);
  await drain();
  const ended = await runQueued();
  assert.ok("state" in ended);
  assert.equal(ended.state, "skipped");
  const [comment, ...others] = comments(14);
  assert.deepEqual(others, []);
  assert.doesNotMatch(comment.body, /The evals start when it is ready/);
  assert.match(comment.body, /⏭️ Skipped: No eval runs: .*send\\_email/);
  headTools.pop();
  await client.exec("update code_agents set status = 'detected' where name = 'Support agent'");
});

/** A check of the pull request at the head commit, in this state since `age` minutes. */
async function seedCheck(pullRequest: number, headSha: string, state: string, age = 60) {
  const { rows } = await client.query<{ id: string }>(
    `insert into pull_request_checks (project_id, repository_id, pull_request, head_sha, base_sha,
        state, reason, created_at)
      values ($1, $2, $3, $4, $5, $6, 'r', now() - make_interval(mins => $7)) returning id`,
    [PROJECT_ID, REPOSITORY.id, pullRequest, headSha, BASE, state, age],
  );
  return rows[0].id;
}

test("an image that comes after the wait starts the timed-out check, one time for two pushes", async () => {
  await client.exec("update jobs set status = 'done' where status = 'queued'");
  const head = "7".repeat(40);
  const id = await seedCheck(20, head, "timed_out");
  const push = () =>
    recordPush(
      {
        projectId: PROJECT_ID,
        versionId: V_HEAD,
        git: {
          commit: head,
          dirty: false,
          repository: { id: REPOSITORY.id, fullName: REPOSITORY.full_name },
          branch: "late",
          pullRequest: 20,
          baseCommit: BASE,
          diff: diffOf("tools/refund_order.py"),
        },
      },
      {
        recordPushedCommit: (row) => store.recordPushedCommit(row, db),
        resumeChecks: (input) => resumeWaitingChecks(input, db),
      },
    );
  const started = async () =>
    (
      await client.query<{ n: number }>(
        "select count(*)::int as n from eval_experiments where name like 'PR #20 %'",
      )
    ).rows[0].n;

  await push();
  await push();
  const waiting = await checkStore(db).get(id);
  assert.equal(waiting?.state, "waiting_image");
  assert.equal(waiting?.reason, "waiting for the image of 7777777");
  const wait = (waiting?.waitUntil?.getTime() ?? 0) - Date.now();
  assert.ok(wait > 29 * 60_000 && wait <= 30 * 60_000, `waits ${wait} ms`);
  assert.equal((await jobsOf()).filter((one) => one.status === "queued").length, 1);
  // Two jobs of the check at the same time: one claims it, so its runs start one time.
  const [job] = (await jobsOf()).filter((one) => one.status === "queued");
  await client.query("update jobs set status = 'done' where id = $1", [job.id]);
  const results = await Promise.all(
    [1, 2].map(() => runBeforeAfter(PROJECT_ID, job.payload, deps())),
  );
  assert.equal(results.filter((one) => "state" in one && one.state === "running").length, 1);
  const runs = (await checkStore(db).get(id))?.runs ?? [];
  assert.equal(runs.length, 1);
  const runsOfOne = await started();
  assert.equal(runsOfOne, runs.filter((run) => !run.reused).length + runs.length);

  // A push while the runs go on, or after them, starts nothing.
  await push();
  assert.equal((await jobsOf()).filter((one) => one.status === "queued").length, 0);
  await checkStore(db).update(id, { state: "done" });
  await push();
  assert.equal((await checkStore(db).get(id))?.state, "done");
  assert.equal(await started(), runsOfOne);
});

test("a push starts again only the newest check of a pull request, and only a timed-out one", async () => {
  await client.exec("update jobs set status = 'done' where status = 'queued'");
  const shaOf = (n: number) => `9${n}`.padEnd(40, "0");
  await seedCheck(21, shaOf(1), "timed_out", 60);
  await seedCheck(21, shaOf(2), "skipped", 30);
  await seedCheck(22, shaOf(3), "failed");
  await seedCheck(23, shaOf(4), "done");
  await seedCheck(24, shaOf(5), "skipped");
  for (const n of [1, 2, 3, 4, 5]) {
    const input = { projectId: PROJECT_ID, repositoryId: REPOSITORY.id, sha: shaOf(n) };
    assert.equal(await resumeWaitingChecks(input, db), 0, shaOf(n));
  }
  assert.equal((await jobsOf()).filter((one) => one.status === "queued").length, 0);
});

test("a time-out never ends a check that a job took, or whose wait is renewed", async () => {
  const checks = checkStore(db);
  const id = await seedCheck(25, "8".repeat(40), "waiting_image");
  const now = new Date();
  await checks.update(id, { waitUntil: new Date(now.getTime() + 1000) });
  assert.equal(await checks.timeOut(id, now, "late"), false);
  await checks.update(id, { waitUntil: now });
  assert.equal(await checks.claim(id, now), true);
  assert.equal(await checks.timeOut(id, now, "late"), false);
  await checks.update(id, { state: "waiting_image", waitUntil: now });
  assert.equal(await checks.timeOut(id, now, "late"), true);
  assert.equal((await checks.get(id))?.state, "timed_out");
});

test("a newer commit skips the check that waits, and leaves the one that runs", async () => {
  const checks = checkStore(db);
  await seedCheck(26, "1".repeat(40), "running", 30);
  const waiting = await seedCheck(26, "2".repeat(40), "waiting_image", 20);
  const newest = await checks.get(await seedCheck(26, "3".repeat(40), "waiting_image", 10));
  assert.ok(newest);
  assert.equal(await checks.supersede(newest), "current");
  assert.deepEqual(
    (await checks.ofPullRequest(PROJECT_ID, REPOSITORY.id, 26)).map((one) => one.state),
    ["waiting_image", "skipped", "running"],
  );
  const skipped = await checks.get(waiting);
  assert.ok(skipped);
  assert.equal(skipped.reason, "a newer commit (3333333) supersedes it");
  assert.equal(await checks.supersede(skipped), "stale");
});

test("two sandboxes that push the same commits each find their own version before", async () => {
  const shas = ["31", "32"].map((one) => one.padEnd(40, "0"));
  const versionOf = (sandbox: number, commit: number) =>
    `77777777-7777-4777-8777-77777777770${sandbox * 2 + commit}`;
  const names = ["orders", "billing"];
  for (const [s, name] of names.entries()) {
    const sandboxId = `88888888-8888-4888-8888-88888888888${s}`;
    await client.query("insert into sandboxes (id, project_id, name) values ($1, $2, $3)", [
      sandboxId,
      PROJECT_ID,
      name,
    ]);
    for (const [c, sha] of shas.entries()) {
      await client.query(
        `insert into sandbox_versions (id, project_id, sandbox_id, bundle_sha256, bundle_bytes,
            config, git_commit, git_dirty, status)
          values ($1, $2, $3, $4, 1, '{}', $5, false, 'ready')`,
        [versionOf(s, c), PROJECT_ID, sandboxId, "3".repeat(64), sha],
      );
    }
  }
  // One row per commit holds the version of the last push only: here always the one of billing.
  for (const [c, sha] of shas.entries()) {
    await store.recordPushedCommit(
      {
        projectId: PROJECT_ID,
        repositoryId: REPOSITORY.id,
        sha,
        baseSha: null,
        branch: "two",
        pullRequest: null,
        title: "Both",
        author: null,
        sandboxVersionId: versionOf(1, c),
        diff: null,
        diffTruncated: false,
      },
      db,
    );
    await client.query(
      "update repository_commits set received_at = now() + $1 * interval '1 second' where sha = $2",
      [c, sha],
    );
  }
  const commits = commitFacts(db);
  for (const [s, name] of names.entries()) {
    const at = (sha: string) => commits.readyVersionAt(PROJECT_ID, REPOSITORY.id, sha, name);
    assert.equal(await at(shas[0]), versionOf(s, 0));
    assert.ok(
      (await commits.versionsAt(PROJECT_ID, REPOSITORY.id, shas[0])).includes(versionOf(s, 0)),
    );
    assert.equal(
      await commits.newestReadyOnBranch(PROJECT_ID, REPOSITORY.id, "two", name),
      versionOf(s, 1),
    );
  }
  assert.equal(await commits.readyVersionAt(PROJECT_ID, REPOSITORY.id, shas[0], "support"), null);
  // A push with uncommitted changes is not the commit.
  await client.query("update sandbox_versions set git_dirty = true where id = $1", [
    versionOf(0, 1),
  ]);
  assert.equal(
    await commits.newestReadyOnBranch(PROJECT_ID, REPOSITORY.id, "two", "orders"),
    versionOf(0, 0),
  );
});

test("a resume never replaces the queued job of a newer head commit", async () => {
  const older = "e".repeat(40);
  const newer = "f".repeat(40);
  await client.exec("update jobs set status = 'done' where status = 'queued'");
  const key = {
    projectId: PROJECT_ID,
    repositoryId: REPOSITORY.id,
    pullRequest: 14,
    baseSha: BASE,
  };
  await queueBeforeAfter({ ...key, headSha: newer }, db);
  await queueBeforeAfter({ ...key, headSha: older }, db, { replace: false });
  const queued = (await jobsOf()).filter((one) => one.status === "queued");
  assert.deepEqual(
    queued.map((one) => (one.payload as { headSha: string }).headSha),
    [newer],
  );
});

test("an eval of another sandbox starts no run", async () => {
  const billing = await seedEval(db, { name: "Billing", content: { sandboxName: "billing" } });
  const before = (await client.query("select count(*)::int as n from eval_experiments")).rows[0];
  const started = await runs().start(PROJECT_ID, [billing.id], V_HEAD, "PR #15");
  assert.deepEqual(started, [
    { evalId: billing.id, experimentId: null, error: "the eval runs on the sandbox billing" },
  ]);
  const after = (await client.query("select count(*)::int as n from eval_experiments")).rows[0];
  assert.deepEqual(after, before);
});

test("the comparison of an eval with two models has no single cost, with one model it has", async () => {
  ready.add(V_HEAD);
  const experimentStore = createDrizzleExperimentStore(db);
  /** The comparison of the same eval on both versions: the large model costs ten times the small. */
  const compared = async (name: string, model: string[]) => {
    const { id: evalId } = await seedEval(db, { name, content: { matrix: { model } } });
    await createDrizzleCaseStore(db).create({
      projectId: PROJECT_ID,
      evalId,
      name: "a",
      labels: [],
      content: content(),
      createdBy: "user_1",
    });
    const ended: string[] = [];
    for (const [version, cost] of [
      [V_BASE, 0.01],
      [V_HEAD, 0.02],
    ] as const) {
      const [{ experimentId, error }] = await runs().start(PROJECT_ID, [evalId], version, name);
      assert.ok(experimentId, error ?? "no run");
      await client.query(
        `update eval_trials set state = 'done', result = 'pass', duration_ms = 1000,
           cost_usd = $2::float8 * (1 + 9 * variant) where experiment_id = $1`,
        [experimentId, cost],
      );
      await experimentStore.close(experimentId, new Date());
      ended.push(experimentId);
    }
    const [before, after] = ended;
    const run = { evalId, eval: name, before, after, reused: false, error: null };
    const comparison = await compareRun(experiments())(PROJECT_ID, run);
    assert.ok(comparison?.ok);
    return comparison.figures;
  };
  assert.deepEqual(await compared("Two models", ["small", "large"]), { variants: 2 });
  const one = await compared("One model", ["large"]);
  assert.ok("costChange" in one);
  assert.equal(one.baseline.meanCostUsd, 0.01);
  assert.equal(one.costChange, 1);
});
