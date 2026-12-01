import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { sealSecret } from "@/lib/platform/secret-box";
import { createSandboxDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/sandboxes/tests/support";
import { slackCaller } from "@/lib/views/slack/api";
import { SLACK_BOT_SCOPES, SLACK_DM_SCOPES } from "@/lib/views/slack/app";
import type { SealedSlackConnection } from "@/lib/views/slack/store";
import { fakeSlack } from "@/lib/views/slack/test-support";
import { createDrizzleCodeAgentStore } from "../code-agents/adapters/drizzle-store";
import { createDrizzleBuildStore } from "./adapters/drizzle";
import type { NewBuild } from "./build-ports";
import { type NotifyDeps, notifyEndedBuilds } from "./notify";
import { requestBuild } from "./service";

/** The Slack message at the end of a build, on PGlite with a fake Slack. */
const SHA = "f".repeat(40);
const KEY = "k".repeat(64);
const TOKEN = "xoxb-s3cret-notify"; // gitleaks:allow (fake test value)
const EMAIL = "ana.s3cret@acme.example";
const ORIGIN = "https://ratel.example";
const CONNECTION: SealedSlackConnection = {
  organizationId: ORGANIZATION_ID,
  teamId: "T1",
  teamName: "Acme",
  lost: false,
  sealedToken: sealSecret(TOKEN, `slack_connections:${ORGANIZATION_ID}`, KEY),
  scopes: [...SLACK_BOT_SCOPES, ...SLACK_DM_SCOPES],
};

let slack: Awaited<ReturnType<typeof fakeSlack>>;
let t: {
  // biome-ignore lint/suspicious/noExplicitAny: a test writes the rows as they are
  client: any;
  // biome-ignore lint/suspicious/noExplicitAny: PGlite stands in for the Postgres client
  db: any;
  codeAgentId: string;
  logs: string[];
  connection: SealedSlackConnection | null;
};

before(async () => {
  slack = await fakeSlack();
});
after(() => slack.close());

beforeEach(async () => {
  const { client, db } = await createSandboxDb();
  await createDrizzleCodeAgentStore(db).save(
    { projectId: PROJECT_ID, repositoryId: 4242, sha: SHA, now: new Date() },
    [
      {
        folder: "agents/support",
        language: "typescript",
        status: "detected",
        manual: {},
        fields: {
          name: "support",
          entryPoint: "src/agent.ts",
          framework: "anthropic-sdk",
          model: null,
          prompts: [],
          tools: [],
          dockerfilePath: null,
          configPath: null,
        },
      },
    ],
  );
  const { rows } = await client.query<{ id: string }>("select id from code_agents");
  t = { client, db, codeAgentId: rows[0]?.id ?? "", logs: [], connection: CONNECTION };
  slack.received = [];
  slack.answer = (request, response) => {
    if (request.path === "/api/users.lookupByEmail") {
      response.end(
        JSON.stringify(
          request.params.email === EMAIL
            ? { ok: true, user: { id: "U0000042" } }
            : { ok: false, error: "users_not_found" },
        ),
      );
    } else response.end(JSON.stringify({ ok: true }));
  };
});

function deps(over: Partial<NotifyDeps> = {}): NotifyDeps {
  return {
    builds: createDrizzleBuildStore(t.db),
    agentName: async () => "support",
    organizationOf: async () => ORGANIZATION_ID,
    emailOf: async (_organizationId, userId) => (userId === "user_ana" ? EMAIL : null),
    sandboxName: async () => "support-sim",
    origin: () => ORIGIN,
    slack: {
      connection: async () => t.connection,
      markLost: async () => {},
      call: slackCaller(slack.url, 1_000),
      key: KEY,
    },
    log: (fields, message) => {
      t.logs.push(JSON.stringify({ fields, message }));
    },
    now: () => new Date(),
    ...over,
  };
}

/** A build that ended in `state`, with this choice. */
async function ended(state: "ready" | "failed", notify: NewBuild["notify"], reason = null) {
  const store = createDrizzleBuildStore(t.db);
  const build = await store.create({
    projectId: PROJECT_ID,
    codeAgentId: t.codeAgentId,
    commitSha: SHA,
    trigger: "manual",
    pullRequest: null,
    state: "queued",
    reason: null,
    notify,
  });
  await store.move(
    build.id,
    ["queued"],
    state,
    state === "failed" ? { reason: reason ?? "builder_failed" } : {},
  );
  return build.id;
}

async function row(buildId: string) {
  const { rows } = await t.client.query(
    "select state, notified_at, notify_error from sandbox_builds where id = $1",
    [buildId],
  );
  return rows[0];
}

/** Links a ready sandbox version to the build. */
async function withVersion(buildId: string) {
  const { rows: sandboxes } = await t.client.query(
    "insert into sandboxes (project_id, name) values ($1, 'support-sim') returning id",
    [PROJECT_ID],
  );
  const { rows } = await t.client.query(
    `insert into sandbox_versions (project_id, sandbox_id, config, bundle_sha256, bundle_bytes, status)
     values ($1, $2, '{"name":"support-sim"}', 'sha', 1, 'ready') returning id`,
    [PROJECT_ID, sandboxes[0].id],
  );
  await t.client.query("update sandbox_builds set sandbox_version_id = $1 where id = $2", [
    rows[0].id,
    buildId,
  ]);
}

const posts = () => slack.received.filter((r) => r.path === "/api/chat.postMessage");

test("a ready build sends a DM to the person who started it, with a link to the sandbox", async () => {
  const id = await ended("ready", { kind: "dm", userId: "user_ana" });
  await withVersion(id);
  assert.deepEqual(await notifyEndedBuilds(deps()), { sent: 1, failed: 0 });
  assert.equal(posts().length, 1);
  const { params, authorization } = posts()[0] ?? { params: {}, authorization: "" };
  assert.equal(authorization, `Bearer ${TOKEN}`);
  assert.equal(params.channel, "U0000042");
  assert.match(params.text ?? "", /support/);
  assert.match(params.text ?? "", /ready/);
  assert.ok(params.text?.includes(`${ORIGIN}/project/${PROJECT_ID}/sandboxes/support-sim`));
  const after = await row(id);
  assert.ok(after.notified_at);
  assert.equal(after.notify_error, null);
});

test("a failed build sends a DM with a link to its build page", async () => {
  const id = await ended("failed", { kind: "dm", userId: "user_ana" });
  await notifyEndedBuilds(deps());
  const text = posts()[0]?.params.text ?? "";
  assert.equal(posts()[0]?.params.channel, "U0000042");
  assert.match(text, /support/);
  assert.match(text, /failed/);
  assert.ok(text.includes(`${ORIGIN}/project/${PROJECT_ID}/sandbox-builds/${id}`));
});

test("a channel choice posts to that channel, and no choice sends nothing", async () => {
  await ended("ready", { kind: "channel", channelId: "C0000007" });
  await ended("failed", null);
  assert.deepEqual(await notifyEndedBuilds(deps()), { sent: 1, failed: 0 });
  assert.deepEqual(
    slack.received.map((r) => [r.path, r.params.channel]),
    [["/api/chat.postMessage", "C0000007"]],
  );
});

test("the message is sent one time only", async () => {
  await ended("ready", { kind: "dm", userId: "user_ana" });
  await Promise.all([notifyEndedBuilds(deps()), notifyEndedBuilds(deps())]);
  await notifyEndedBuilds(deps());
  assert.equal(posts().length, 1);
});

test("a build that has not ended sends nothing yet", async () => {
  const store = createDrizzleBuildStore(t.db);
  await store.create({
    projectId: PROJECT_ID,
    codeAgentId: t.codeAgentId,
    commitSha: SHA,
    trigger: "manual",
    pullRequest: null,
    state: "queued",
    reason: null,
    notify: { kind: "dm", userId: "user_ana" },
  });
  assert.deepEqual(await notifyEndedBuilds(deps()), { sent: 0, failed: 0 });
  assert.deepEqual(slack.received, []);
});

test("a DM that cannot be sent sends nothing and keeps the reason on the build", async () => {
  const outside = await ended("ready", { kind: "dm", userId: "user_bob" });
  await notifyEndedBuilds(deps({ emailOf: async () => "bob@elsewhere.example" }));
  assert.equal(posts().length, 0);
  assert.equal((await row(outside)).notify_error, "not_found");

  const noEmail = await ended("ready", { kind: "dm", userId: "user_bob" });
  await notifyEndedBuilds(deps());
  assert.equal((await row(noEmail)).notify_error, "no_email");

  t.connection = { ...CONNECTION, scopes: null };
  const old = await ended("ready", { kind: "dm", userId: "user_ana" });
  await notifyEndedBuilds(deps());
  assert.equal((await row(old)).notify_error, "no_scope");

  t.connection = null;
  const none = await ended("failed", { kind: "channel", channelId: "C0000007" });
  await notifyEndedBuilds(deps());
  assert.equal((await row(none)).notify_error, "no_connection");
  assert.equal(posts().length, 0);
});

test("a Slack error is logged without the token or the email, and never fails the build", async () => {
  slack.answer = (request, response) => {
    if (request.path === "/api/users.lookupByEmail") {
      response.end(JSON.stringify({ ok: true, user: { id: "U0000042" } }));
    } else response.destroy();
  };
  const id = await ended("ready", { kind: "dm", userId: "user_ana" });
  assert.deepEqual(await notifyEndedBuilds(deps()), { sent: 0, failed: 1 });
  const after = await row(id);
  assert.equal(after.state, "ready");
  assert.equal(after.notify_error, "slack_error");
  assert.ok(t.logs.length > 0);
  const logs = t.logs.join("\n");
  assert.doesNotMatch(logs, /s3cret/);

  // A port that throws is caught too.
  const thrown = await ended("failed", { kind: "dm", userId: "user_ana" });
  const result = await notifyEndedBuilds(
    deps({
      emailOf: async () => {
        throw new Error(`lookup of ${EMAIL} failed`);
      },
    }),
  );
  assert.deepEqual(result, { sent: 0, failed: 1 });
  assert.equal((await row(thrown)).state, "failed");
  assert.doesNotMatch(t.logs.join("\n"), /s3cret/);
});

test("requestBuild keeps the choice on the build", async () => {
  const build = await requestBuild(
    {
      projectId: PROJECT_ID,
      codeAgentId: t.codeAgentId,
      commitSha: SHA,
      trigger: "manual",
      notify: { kind: "channel", channelId: "C0000007" },
    },
    {
      builds: createDrizzleBuildStore(t.db),
      agentKeyOf: async () => null,
      traces: { count: async () => 0 },
      queue: async () => {},
    },
  );
  const stored = await createDrizzleBuildStore(t.db).get(build.id);
  assert.deepEqual(stored?.notify, { kind: "channel", channelId: "C0000007" });

  // A second request that the waiting build takes keeps its choice, or takes the new one.
  const again = await requestBuild(
    {
      projectId: PROJECT_ID,
      codeAgentId: t.codeAgentId,
      commitSha: "a".repeat(40),
      trigger: "manual",
      notify: { kind: "dm", userId: "user_ana" },
    },
    {
      builds: createDrizzleBuildStore(t.db),
      agentKeyOf: async () => null,
      traces: { count: async () => 0 },
      queue: async () => {},
    },
  );
  assert.equal(again.id, build.id);
  assert.deepEqual((await createDrizzleBuildStore(t.db).get(build.id))?.notify, {
    kind: "dm",
    userId: "user_ana",
  });
});

test("a member changes or clears only their own DM choice; a teammate's DM choice stays", async () => {
  const store = createDrizzleBuildStore(t.db);
  const deps = {
    builds: store,
    agentKeyOf: async () => null,
    traces: { count: async () => 0 },
    queue: async () => {},
  };
  const ana = { kind: "dm" as const, userId: "user_ana" };
  const build = await requestBuild(
    {
      projectId: PROJECT_ID,
      codeAgentId: t.codeAgentId,
      commitSha: SHA,
      trigger: "manual",
      notify: ana,
      by: "user_ana",
    },
    deps,
  );

  assert.equal(await store.setNotify(PROJECT_ID, build.id, null, "user_bob"), false);
  const channel = { kind: "channel" as const, channelId: "C0000007" };
  assert.equal(await store.setNotify(PROJECT_ID, build.id, channel, "user_bob"), false);
  assert.equal(await store.setNotify(PROJECT_ID, build.id, channel, null), false);
  const bob = { kind: "dm" as const, userId: "user_bob" };
  const again = await requestBuild(
    {
      projectId: PROJECT_ID,
      codeAgentId: t.codeAgentId,
      commitSha: "a".repeat(40),
      trigger: "manual",
      notify: bob,
      by: "user_bob",
    },
    deps,
  );
  assert.equal(again.id, build.id);
  assert.deepEqual(again.notify, ana);
  assert.deepEqual((await store.get(build.id))?.notify, ana);

  assert.equal(await store.setNotify(PROJECT_ID, build.id, null, "user_ana"), true);
  assert.equal((await store.get(build.id))?.notify, null);
  assert.equal(await store.setNotify(PROJECT_ID, build.id, channel, "user_bob"), true);
});
