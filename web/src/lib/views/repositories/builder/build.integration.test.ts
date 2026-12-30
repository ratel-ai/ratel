import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { resolveConfig } from "@/config";
import { createRemoteSandboxBuilder } from "@/lib/adapters/oss/remote-sandbox-builder";
import type { SandboxBuilderPort, SandboxBuildTools } from "@/lib/contracts/sandbox-builder";
import { emptyTarball } from "@/lib/contracts/sandbox-builder.contract";
import {
  createFakeSandboxBuilder,
  type FakeSandboxBuilderOptions,
} from "@/lib/contracts/sandbox-builder.fake";
import { createInMemoryUsageLimits } from "@/lib/contracts/usage-limits.fake";
import { resolveProjectFromBearer } from "@/lib/platform/api-key-bearer";
import { hashApiKey } from "@/lib/platform/api-keys";
import { BEARER_ROUTE_SCOPES } from "@/lib/platform/api-keys/routes";
import { seedSpans } from "@/lib/platform/clickhouse/seed/test-support";
import { testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";
import { createRatelCloudClient } from "@/lib/platform/ratel-cloud/client";
import { sealSecret } from "@/lib/platform/sealed-secrets";
import { createDrizzleBuildStore as createImageBuildStore } from "@/lib/views/sandboxes/adapters/drizzle-build-store";
import { createDrizzleSecretStore } from "@/lib/views/sandboxes/adapters/drizzle-secret-store";
import { createDrizzleVersionStore } from "@/lib/views/sandboxes/adapters/drizzle-version-store";
import { createDrizzleVmStore } from "@/lib/views/sandboxes/adapters/drizzle-vm-store";
import { createLocalBundleStore } from "@/lib/views/sandboxes/adapters/local-bundle-store";
import { sandboxesEnabledForProject, sandboxesOffForAll } from "@/lib/views/sandboxes/gate";
import { runImageBuild } from "@/lib/views/sandboxes/image-build-job";
import {
  handleCreateVersion,
  handleFinalizeVersion,
  handleUploadBundle,
  type PushApiDeps,
  type PushPipelineDeps,
  pushVersionInProcess,
} from "@/lib/views/sandboxes/push-api";
import { scriptAgent } from "@/lib/views/sandboxes/tests/fake-agent";
import { createFakeProvider, type FakeProvider } from "@/lib/views/sandboxes/tests/fake-provider";
import {
  type FakeRatelCloudServer,
  fail,
  startFakeRatelCloudServer,
} from "@/lib/views/sandboxes/tests/fake-ratel-cloud-server";
import {
  bundleInfo,
  CONFIG,
  createSandboxDb,
  IMAGE,
  ORGANIZATION_ID,
  PROJECT_ID,
  tarGz,
} from "@/lib/views/sandboxes/tests/support";
import { commitFacts } from "../before-after/store";
import { createDrizzleDailySpend } from "../budget/daily-spend";
import { createDrizzleCodeAgentStore } from "../code-agents/adapters/drizzle-store";
import { packRepository } from "../ratel-cloud/pack";
import {
  agentKeyOf,
  buildAgentOf,
  buildKeys,
  buildVersions,
  commitVersionWriter,
  createDrizzleBuildStore,
  liveBuildJobIds,
  spanTraceSource,
  toolNotesWriter,
} from "./adapters/drizzle";
import { runSandboxBuild } from "./build";
import type { BuildDrainDeps, BuildJobDeps, ReplayRunner } from "./build-ports";
import { type BuildReason, REASON_TEXT } from "./domain/state";
import { advanceBuilds, REPLAY_START_HOLD_MS } from "./drain";
import { requestBuild } from "./service";
import { listSandboxBuilds, startSandboxBuild } from "./view";

/**
 * A build from `queued` to `ready` on PGlite, through the sandbox builder port with its in-memory
 * fake. The fake builder pushes its version through the real push API with the key the core lends
 * it into the local bundle store, the image build job prepares it on the fake provider, and the
 * drain step replays the traces.
 */
const NOW = new Date("2026-11-30T09:00:00Z");
const SHA = "d".repeat(40);
const ON = resolveConfig({ env: { FF_EVALS: "1" } });
const SEALING = Buffer.alloc(32, 9);
const BUNDLE = tarGz([{ name: "manifest.json", body: "[]" }]);
const NOTES = [{ name: "lookup_order", source: "code" as const, notes: "Ids start with A." }];

let t: {
  // biome-ignore lint/suspicious/noExplicitAny: a test reads the rows as they are
  client: any;
  // biome-ignore lint/suspicious/noExplicitAny: PGlite stands in for the Postgres client
  db: any;
  codeAgentId: string;
  queued: string[];
  builderRuns: number;
  spends: number[];
  /** The VMs the core lends the builder. */
  builderVms: FakeProvider;
};

beforeEach(async () => {
  // Each test starts with no traces: the test process's ClickHouse keeps the earlier tests' spans.
  await testProcessClickHouse()!.client.command({ query: "TRUNCATE TABLE spans" });
  const { client, db } = await createSandboxDb();
  await createDrizzleCodeAgentStore(db).save(
    { projectId: PROJECT_ID, repositoryId: 4242, sha: SHA, now: NOW },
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
          model: "claude-sonnet-5-5",
          prompts: [{ name: "SYSTEM", text: "You help with orders." }],
          tools: [
            { name: "lookup_order", description: "Reads an order.", schema: null, kind: "tool" },
          ],
          dockerfilePath: null,
          configPath: null,
        },
      },
    ],
  );
  const { rows } = await client.query<{ id: string }>("select id from code_agents");
  const codeAgentId = rows[0]?.id ?? "";
  await client.query(
    `insert into code_agent_links (code_agent_id, project_id, agent_key, source, confidence) values ($1, $2, 'support-agent', 'manual', 1)`,
    [codeAgentId, PROJECT_ID],
  );
  t = {
    client,
    db,
    codeAgentId,
    queued: [],
    builderRuns: 0,
    spends: [],
    builderVms: createFakeProvider(),
  };
});

/**
 * `count` traces of the agent key, each with one chat span and one lookup_order call. One insert
 * writes them all: one insert per span made this seed most of the file's time.
 */
async function seedTraces(count: number) {
  const spans: Parameters<typeof seedSpans>[0][number][] = [];
  for (let i = 0; i < count; i += 1) {
    const traceId = randomUUID().replaceAll("-", "");
    const at = new Date(NOW.getTime() - (i + 1) * 60_000);
    const span = (attributes: Record<string, string>, offsetMs: number) => {
      const started = new Date(at.getTime() + offsetMs);
      spans.push({
        id: randomUUID(),
        projectId: PROJECT_ID,
        traceId,
        spanId: randomUUID().replaceAll("-", "").slice(0, 16),
        name: "span",
        kind: 1,
        spanClass: "genai",
        startedAt: started,
        endedAt: started,
        durationMs: 1,
        statusCode: 0,
        attributes,
        agentKey: "support-agent",
      });
    };
    span(
      {
        "gen_ai.input.messages": JSON.stringify([
          { role: "user", content: `Where is order A${i}?` },
        ]),
      },
      0,
    );
    span(
      {
        "gen_ai.tool.name": "lookup_order",
        "gen_ai.tool.call.arguments": JSON.stringify({ order_id: `A${i}` }),
        "gen_ai.tool.call.result": JSON.stringify({ status: "shipped" }),
      },
      10,
    );
  }
  await seedSpans(spans);
}

const bundles = createLocalBundleStore(mkdtempSync(join(tmpdir(), "builder-bundles-")));
const vms = createFakeProvider();
scriptAgent(vms);

/** `ratel push` with this key, as the builder runs it, through the real push API. */
async function push(key: string, config: Record<string, unknown> = CONFIG): Promise<string> {
  const deps = {
    offForAll: () => sandboxesOffForAll({ config: ON, port: undefined, edition: "Ratel OSS" }),
    authenticate: () =>
      resolveProjectFromBearer(
        new Request("http://x", { headers: { authorization: `Bearer ${key}` } }),
        BEARER_ROUTE_SCOPES["POST /api/v1/sandboxes/versions"],
        {
          isDbConfigured: () => true,
          hashApiKey,
          findActiveApiKeyByHash: async (hash) => {
            const { rows } = await t.client.query(
              "select id, project_id, key_prefix, scopes from api_keys where key_hash = $1 and revoked_at is null",
              [hash],
            );
            const row = rows[0];
            return row
              ? {
                  id: row.id,
                  projectId: row.project_id,
                  keyPrefix: row.key_prefix,
                  scopes: row.scopes,
                  rateLimitPerMinute: null,
                }
              : null;
          },
          touchApiKey: async () => {},
        },
      ),
    enabled: (projectId) =>
      sandboxesEnabledForProject(projectId, { config: ON, port: undefined, edition: "Ratel OSS" }),
    organizationIdOf: async () => ORGANIZATION_ID,
    versions: () => createDrizzleVersionStore(t.db),
    bundles: () => bundles,
    limits: () => createInMemoryUsageLimits(),
    providerConfigured: () => true,
    onUploaded: async () => {},
    publicOrigin: () => "https://ratel.example",
    recordCommit: async () => {},
  } satisfies PushApiDeps;
  const post = (body: string | Buffer) =>
    new Request("http://x", { method: "POST", body: body as BodyInit });
  const created = await handleCreateVersion(
    post(
      JSON.stringify({
        config,
        image: IMAGE,
        git: { commit: SHA, dirty: false },
        bundle: bundleInfo(BUNDLE),
      }),
    ),
    deps,
  );
  assert.equal(created.status, 201, await created.clone().text());
  const { versionId } = (await created.json()) as { versionId: string };
  assert.equal((await handleUploadBundle(post(BUNDLE), versionId, deps)).status, 204);
  assert.equal((await handleFinalizeVersion(new Request("http://x"), versionId, deps)).status, 202);
  return versionId;
}

/** The image build job of a version, as the worker runs it after the push. */
async function prepare(versionId: string) {
  const secrets = createDrizzleSecretStore(t.db);
  await secrets.set(
    PROJECT_ID,
    "OPENAI_API_KEY",
    sealSecret(SEALING, { projectId: PROJECT_ID, name: "OPENAI_API_KEY" }, "sk-1"),
    "user_1",
  );
  return runImageBuild(
    PROJECT_ID,
    { versionId },
    {
      builds: createImageBuildStore(t.db),
      bundles,
      provider: vms,
      deploymentId: "test-deployment",
      secrets,
      vms: createDrizzleVmStore(t.db),
      limits: createInMemoryUsageLimits(),
      organizationIdOf: async () => ORGANIZATION_ID,
      callbackUrl: () => "https://ratel.example",
      sealingKey: () => ({ ok: true, key: SEALING }),
      enabled: async () => true,
      now: () => new Date(),
      every: () => () => {},
    },
  );
}

/** The fake builder port: it pushes with the lent key (unless `pushes` is false), then ends as told. */
function builder(over: FakeSandboxBuilderOptions = {}): SandboxBuilderPort {
  const fake = createFakeSandboxBuilder({
    onPush: async (key) => void (await push(key)),
    toolNotes: NOTES,
    ...over,
  });
  return {
    async build(request, tools) {
      t.builderRuns += 1;
      assert.equal(request.cases.length, 20);
      return fake.build(request, tools);
    },
  };
}

function jobDeps(port: SandboxBuilderPort, budgets: { repo_builder?: number } = {}): BuildJobDeps {
  return {
    builds: createDrizzleBuildStore(t.db),
    agent: buildAgentOf(t.db),
    tarball: async () => emptyTarball(),
    traces: spanTraceSource(() => NOW),
    builder: port,
    vms: t.builderVms,
    keys: buildKeys(t.db),
    versions: buildVersions(t.db),
    limits: createInMemoryUsageLimits({}, budgets),
    spend: createDrizzleDailySpend(t.db, "repo_builder"),
    organizationOf: async () => ORGANIZATION_ID,
    callbackUrl: () => "https://ratel.example",
    recordSpend: (_subject, usd) => {
      t.spends.push(usd);
    },
    now: () => NOW,
  };
}

/** Replays: each case's run answers the tool calls of production, but the first one. */
function replay(): ReplayRunner & { started: number } {
  const runner = {
    started: 0,
    async start() {
      runner.started += 1;
      return `run-${runner.started}`;
    },
    async result(_projectId: string, runId: string) {
      return runId === "run-1" ? [] : ["lookup_order"];
    },
  };
  return runner;
}

function drainDeps(runner: ReplayRunner = replay()): BuildDrainDeps {
  return {
    builds: createDrizzleBuildStore(t.db),
    agentKeyOf: agentKeyOf(t.db),
    traces: spanTraceSource(() => NOW),
    versions: buildVersions(t.db),
    replay: runner,
    organizationOf: async () => ORGANIZATION_ID,
    queue: async (_projectId, buildId) => {
      t.queued.push(buildId);
    },
    saveToolNotes: toolNotesWriter(t.db),
    recordVersion: commitVersionWriter(t.db),
    observeReady: async () => {},
    now: () => NOW,
  };
}

const request = (deps = drainDeps()) =>
  requestBuild(
    { projectId: PROJECT_ID, codeAgentId: t.codeAgentId, commitSha: SHA, trigger: "push" },
    { builds: deps.builds, agentKeyOf: deps.agentKeyOf, traces: deps.traces, queue: deps.queue },
  );

async function buildRow(id: string) {
  const { rows } = await t.client.query("select * from sandbox_builds where id = $1", [id]);
  return rows[0];
}

async function keysRevoked(): Promise<boolean[]> {
  const { rows } = await t.client.query("select revoked_at from api_keys order by created_at");
  return rows.map((row: { revoked_at: Date | null }) => row.revoked_at !== null);
}

/** A whole build: the request, the job, the image, the drain. */
async function fullBuild(port = builder()) {
  const build = await request();
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, jobDeps(port));
  const row = await buildRow(build.id);
  if (row.sandbox_version_id) await prepare(row.sandbox_version_id);
  await advanceBuilds(drainDeps()); // starts the replay
  await advanceBuilds(drainDeps()); // reads the runs
  return buildRow(build.id);
}

test("with fewer than 20 traces a build waits and no job starts; the 20th trace queues it", async () => {
  await seedTraces(19);
  const build = await request();
  assert.equal(build.state, "waiting_for_traces");
  assert.deepEqual(t.queued, []);
  assert.deepEqual(await advanceBuilds(drainDeps()), { queued: 0, ready: 0, failed: 0 });
  await seedTraces(1);
  assert.deepEqual(await advanceBuilds(drainDeps()), { queued: 1, ready: 0, failed: 0 });
  assert.deepEqual(t.queued, [build.id]);
  assert.equal((await buildRow(build.id)).state, "queued");
});

test("a build goes from queued to ready, links its version, and writes faithfulness and tool notes", async () => {
  await seedTraces(20);
  const build = await request();
  assert.equal(build.state, "queued");
  assert.deepEqual(t.queued, [build.id]);
  const row = await fullBuild();
  assert.equal(row.state, "ready", JSON.stringify(row.reason));
  assert.ok(row.sandbox_version_id);
  const { rows: versions } = await t.client.query(
    "select status from sandbox_versions where id = $1",
    [row.sandbox_version_id],
  );
  assert.equal(versions[0].status, "ready");
  assert.equal(row.spend_usd, 1.5);
  assert.deepEqual(t.spends, [1.5]);
  // 20 cases, the first run called no tool: 19 of 20 match production.
  assert.equal(row.replay.length, 20);
  assert.equal(row.faithfulness, 19 / 20);
  const { rows: simulators } = await t.client.query(
    "select tool_name, source, notes from tool_simulators",
  );
  assert.deepEqual(simulators, [
    { tool_name: "lookup_order", source: "code", notes: "Ids start with A." },
  ]);
  assert.ok((await keysRevoked()).every(Boolean));
});

test("the tool source of the simulator row equals the source in the build result", async () => {
  await seedTraces(20);
  for (const source of ["recorded", "generated", "code"] as const) {
    const row = await fullBuild(
      builder({ toolNotes: [{ name: "lookup_order", source, notes: "n" }] }),
    );
    assert.equal(row.state, "ready", JSON.stringify(row.reason));
    assert.equal(row.tool_notes[0].source, source);
    const { rows } = await t.client.query("select source from tool_simulators");
    assert.deepEqual(rows, [{ source }], source);
  }
});

test("budget_reached keeps the earlier ready version active and withdraws the new one", async () => {
  await seedTraces(20);
  const good = await fullBuild();
  assert.equal(good.state, "ready");
  const stopped = await fullBuild(builder({ status: "over_budget", spendUsd: 5.2 }));
  assert.equal(stopped.state, "failed");
  assert.equal(stopped.reason, "budget_reached");
  const newest = await createDrizzleVersionStore(t.db).newestReady(PROJECT_ID, CONFIG.name);
  assert.equal(newest?.id, good.sandbox_version_id);
  const { rows } = await t.client.query(
    "select status from sandbox_versions where api_key_id = $1",
    [stopped.build_key_id],
  );
  assert.deepEqual(rows, [{ status: "failed" }]);
  assert.ok((await keysRevoked()).every(Boolean));
});

test("the build key is revoked in every end state", async () => {
  await seedTraces(20);
  const cases = [
    { port: builder({ pushes: false }), reason: "no_version" },
    { port: builder({ status: "failed" }), reason: "builder_failed" },
    { port: builder({ status: "timed_out" }), reason: "budget_reached" },
    { port: builder({ throws: new Error("the VM went away") }), reason: "error" },
  ];
  for (const { port, reason } of cases) {
    const build = await request();
    await runSandboxBuild(PROJECT_ID, { buildId: build.id }, jobDeps(port));
    const row = await buildRow(build.id);
    assert.equal(row.state, "failed", reason);
    assert.equal(row.reason, reason);
    assert.ok(row.build_key_id, reason);
  }
  const revoked = await keysRevoked();
  assert.equal(revoked.length, cases.length);
  assert.ok(revoked.every(Boolean));
});

test("the organization's daily builder budget refuses a build before any key or VM", async () => {
  await seedTraces(20);
  const build = await request();
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, jobDeps(builder(), { repo_builder: 1 }));
  const row = await buildRow(build.id);
  assert.equal(row.state, "failed");
  assert.equal(row.reason, "daily_budget");
  assert.equal(t.builderRuns, 0);
  assert.deepEqual(await keysRevoked(), []);
});

test("a second push replaces the queued build: one build, the newer commit, one job", async () => {
  await seedTraces(20);
  const first = await request();
  const second = await requestBuild(
    {
      projectId: PROJECT_ID,
      codeAgentId: t.codeAgentId,
      commitSha: "e".repeat(40),
      trigger: "push",
    },
    {
      builds: createDrizzleBuildStore(t.db),
      agentKeyOf: agentKeyOf(t.db),
      traces: spanTraceSource(() => NOW),
      queue: drainDeps().queue,
    },
  );
  assert.equal(second.id, first.id);
  assert.equal((await buildRow(first.id)).commit_sha, "e".repeat(40));
  assert.deepEqual(t.queued, [first.id]);
  const { rows } = await t.client.query("select count(*)::int as n from sandbox_builds");
  assert.equal(rows[0].n, 1);
});

test("a manual build of an agent whose build still waits reuses it and takes the new notify", async () => {
  const first = await request();
  const deps = drainDeps();
  const second = await requestBuild(
    {
      projectId: PROJECT_ID,
      codeAgentId: t.codeAgentId,
      commitSha: SHA,
      trigger: "manual",
      notify: { kind: "dm", userId: "user_ana" },
    },
    { builds: deps.builds, agentKeyOf: deps.agentKeyOf, traces: deps.traces, queue: deps.queue },
  );
  assert.equal(second.id, first.id, "the wizard's build page opens the waiting build");
  assert.deepEqual((await buildRow(first.id)).notify, { kind: "dm", userId: "user_ana" });
  const { rows } = await t.client.query("select count(*)::int as n from sandbox_builds");
  assert.equal(rows[0].n, 1);
});

test("one build of a code agent runs at a time: the next waits, and the drain step queues it again", async () => {
  await seedTraces(20);
  const running = await request();
  await t.client.query(
    "update sandbox_builds set state = 'building', phase = 'builder', phase_at = $2 where id = $1",
    [running.id, NOW],
  );
  const next = await request();
  assert.notEqual(next.id, running.id);
  await runSandboxBuild(PROJECT_ID, { buildId: next.id }, jobDeps(builder()));
  assert.equal((await buildRow(next.id)).state, "queued");
  assert.equal(t.builderRuns, 0);
  // The running one ends; five minutes later the drain step queues the waiting one again.
  await t.client.query(
    "update sandbox_builds set state = 'failed', reason = 'error' where id = $1",
    [running.id],
  );
  // The build's created_at is the database clock: six minutes after it.
  const later = { ...drainDeps(), now: () => new Date(Date.now() + 6 * 60_000) };
  t.queued.length = 0;
  await advanceBuilds(later);
  assert.deepEqual(t.queued, [next.id]);
  await advanceBuilds(later);
  assert.deepEqual(t.queued, [next.id]);
});

test("a ready build records its version on the commit of repository_commits", async () => {
  await seedTraces(20);
  await t.client.query(
    `insert into repository_commits (project_id, repository_id, sha, branch, title, status) values ($1, 4242, $2, 'main', 'change', 'queued')`,
    [PROJECT_ID, SHA],
  );
  const row = await fullBuild();
  const { rows } = await t.client.query(
    "select status, sandbox_version_id from repository_commits where sha = $1",
    [SHA],
  );
  assert.deepEqual(rows[0], { status: "ready", sandbox_version_id: row.sandbox_version_id });
});

test("a ready build of a commit Ratel never recorded records it on the default branch, so a before/after finds it", async () => {
  await seedTraces(20);
  // The first build of the wizard: the commit the agent was detected at, pushed before the link.
  await t.client.query(
    `insert into project_repositories (project_id, repository_id, full_name, installation_id, default_branch, linked_by) values ($1, 4242, 'acme/agents', 77, 'trunk', 'user_1')`,
    [PROJECT_ID],
  );
  const row = await fullBuild();
  const { rows } = await t.client.query(
    "select repository_id, branch, pull_request, status, sandbox_version_id, source from repository_commits where sha = $1",
    [SHA],
  );
  assert.deepEqual(rows, [
    {
      repository_id: 4242,
      branch: "trunk",
      pull_request: null,
      status: "ready",
      sandbox_version_id: row.sandbox_version_id,
      source: "build",
    },
  ]);
  assert.equal(
    await commitFacts(t.db).newestReadyOnBranch(PROJECT_ID, 4242, "trunk", CONFIG.name),
    row.sandbox_version_id,
  );
});

test("the view shows the waiting text, then the ready build with its active version and tool sources", async () => {
  await t.client.query("update code_agents set sandbox_path = 'simulated'");
  await seedTraces(7);
  await request();
  const [waiting] = await listSandboxBuilds(PROJECT_ID, t.db, () => NOW);
  assert.equal(waiting?.latest?.state, "waiting_for_traces");
  assert.equal(
    waiting?.latest?.reasonText,
    "The build starts when 20 traces of this agent arrived: 7 so far, 13 more needed.",
  );
  assert.equal(waiting?.active, null);

  await seedTraces(13);
  await advanceBuilds(drainDeps());
  const build = await buildRow(
    (await createDrizzleBuildStore(t.db).recent(PROJECT_ID, 1))[0]?.id ?? "",
  );
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, jobDeps(builder()));
  await prepare((await buildRow(build.id)).sandbox_version_id);
  await advanceBuilds(drainDeps());
  await advanceBuilds(drainDeps());
  const [ready] = await listSandboxBuilds(PROJECT_ID, t.db, () => NOW);
  assert.equal(ready?.latest?.state, "ready");
  assert.equal(ready?.active?.sandboxName, CONFIG.name);
  assert.equal(ready?.active?.faithfulness, 19 / 20);
  assert.deepEqual(ready?.tools, [{ name: "lookup_order", source: "code", exampleCount: 0 }]);
});

test("50 older builds that wait for traces do not starve a build that runs", async () => {
  await seedTraces(20);
  for (let pr = 1; pr <= 50; pr += 1) {
    await t.client.query(
      `insert into sandbox_builds (project_id, code_agent_id, commit_sha, trigger, pull_request, state, created_at)
       values ($1, $2, $3, 'pull_request', $4, 'waiting_for_traces', now() - interval '30 days')`,
      [PROJECT_ID, t.codeAgentId, SHA, pr],
    );
  }
  const row = await fullBuild();
  assert.equal(row.state, "ready");
});

test("an error right after the key is made still revokes it and frees the day's hold", async () => {
  await seedTraces(20);
  const build = await request();
  const deps = jobDeps(builder(), { repo_builder: 100 });
  const store = deps.builds;
  deps.builds = {
    ...store,
    async patch(id, patch) {
      if (patch.buildKeyId) throw new Error("database went away");
      return store.patch(id, patch);
    },
  };
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, deps);
  assert.equal((await buildRow(build.id)).reason, "error");
  assert.deepEqual(await keysRevoked(), [true]);
  const { rows } = await t.client.query("select usd from repository_daily_spend");
  assert.equal(rows[0].usd, 0);
  assert.equal(t.builderRuns, 0);
});

test("a callback URL that throws fails the build and holds nothing of the day's budget", async () => {
  await seedTraces(20);
  const build = await request();
  const deps = jobDeps(builder(), { repo_builder: 100 });
  deps.callbackUrl = () => {
    throw new Error("APP_PUBLIC_URL is not set");
  };
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, deps);
  assert.equal((await buildRow(build.id)).reason, "error");
  const { rows } = await t.client.query("select usd from repository_daily_spend");
  assert.equal(Number(rows[0]?.usd ?? 0), 0);
  assert.equal(t.builderRuns, 0);
});

test("two queued builds of one agent started at once: only one claims, the other stays queued", async () => {
  await seedTraces(20);
  const first = await request();
  const second = await requestBuild(
    {
      projectId: PROJECT_ID,
      codeAgentId: t.codeAgentId,
      commitSha: "f".repeat(40),
      trigger: "pull_request",
      pullRequest: 7,
    },
    {
      builds: createDrizzleBuildStore(t.db),
      agentKeyOf: agentKeyOf(t.db),
      traces: spanTraceSource(() => NOW),
      queue: drainDeps().queue,
    },
  );
  await Promise.all([
    runSandboxBuild(PROJECT_ID, { buildId: first.id }, jobDeps(builder())),
    runSandboxBuild(PROJECT_ID, { buildId: second.id }, jobDeps(builder())),
  ]);
  assert.equal(t.builderRuns, 1);
  const states = [(await buildRow(first.id)).state, (await buildRow(second.id)).state].sort();
  assert.deepEqual(states, ["building", "queued"]);
});

test("a version pushed after the drain already failed the build is withdrawn", async () => {
  await seedTraces(20);
  const build = await request();
  // The drain step gives up on the builder while it still works; the builder then pushes.
  const late = builder({
    onStart: async () => {
      await t.client.query(
        "update sandbox_builds set state = 'failed', reason = 'error' where id = $1",
        [build.id],
      );
    },
  });
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, jobDeps(late));
  const { rows } = await t.client.query("select status from sandbox_versions");
  assert.deepEqual(rows, [{ status: "failed" }]);
});

test("the builder gets the agent's facts, 20 redacted cases, the limits and Ratel's API address", async () => {
  await seedTraces(20);
  const fake = createFakeSandboxBuilder({ onPush: async (key) => void (await push(key)) });
  const build = await request();
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, jobDeps(fake));
  const [sent] = fake.requests;
  assert.equal(sent?.buildId, build.id);
  assert.equal(sent?.organizationId, ORGANIZATION_ID);
  assert.equal(sent?.commitSha, SHA);
  assert.equal(sent?.agent.name, "support");
  assert.equal(sent?.agent.folder, "agents/support");
  assert.deepEqual(sent?.limits, { usd: 5, minutes: 25 });
  assert.deepEqual(sent?.toolNames, ["lookup_order"]);
  assert.equal(sent?.ratelApiUrl, "https://ratel.example/api/v1");
  assert.equal(sent?.sandboxName, "support", "a first build gets the default name of its agent");
  assert.equal(sent?.cases.length, 20);
  assert.equal(sent?.cases[0]?.toolCalls[0]?.name, "lookup_order");
});

test("the core starts the builder's VMs closed, with no snapshot, and deletes each VM it left", async () => {
  await seedTraces(20);
  const leaky: SandboxBuilderPort = {
    async build(_request, tools) {
      await tools.vm.start({ egress: ["pypi.org"], ttlS: 999_999 });
      return { status: "failed", log: "", spendUsd: 0, toolNotes: [] };
    },
  };
  const build = await request();
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, jobDeps(leaky));
  const [start] = t.builderVms.starts;
  assert.ok(start);
  assert.equal(start.network.inbound, "closed");
  assert.deepEqual(start.network.outbound, { mode: "allow", allow: ["pypi.org", "ratel.example"] });
  assert.equal(start.keepSnapshots, false);
  assert.equal(start.purpose, "run");
  assert.equal(start.ttlS, 25 * 60 + 30 * 60);
  assert.deepEqual(t.builderVms.deleted, [start.vmRef]);
  assert.equal((await buildRow(build.id)).reason, "builder_failed");
});

test("a builder writes files only under /home/user and /tmp of its VMs", async () => {
  await seedTraces(20);
  const refused: string[] = [];
  const writer: SandboxBuilderPort = {
    async build(_request, tools) {
      const { vmRef } = await tools.vm.start({ egress: [], ttlS: 60 });
      const body = Buffer.from("x");
      for (const path of [
        "/etc/profile",
        "/home/user/../../etc/profile",
        "relative",
        "/home/userx/a",
      ]) {
        await tools.vm.writeFile(vmRef, { path, body }).catch(() => refused.push(path));
      }
      await tools.vm.writeFile(vmRef, { path: "/home/user/repo/a.txt", body });
      await tools.vm.writeFile(vmRef, { path: "/tmp/b.txt", body });
      return { status: "failed", log: "", spendUsd: 0, toolNotes: [] };
    },
  };
  const build = await request();
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, jobDeps(writer));
  assert.equal(refused.length, 4);
  assert.deepEqual(
    t.builderVms.writes.map((w) => w.path),
    ["/home/user/repo/a.txt", "/tmp/b.txt"],
  );
});

test("a builder cannot use a VM of another build", async () => {
  await seedTraces(20);
  const { vmRef } = await t.builderVms.startVm({
    projectId: PROJECT_ID,
    purpose: "run",
    ttlS: 60,
    labels: {},
    network: { inbound: "closed", outbound: { mode: "deny" } },
    keepSnapshots: false,
  });
  const intruder: SandboxBuilderPort = {
    async build(_request, tools) {
      await tools.vm.exec(vmRef, { command: "cat /etc/hostname", timeoutS: 5 });
      return { status: "succeeded", log: "", spendUsd: 0, toolNotes: [] };
    },
  };
  const build = await request();
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, jobDeps(intruder));
  assert.equal((await buildRow(build.id)).reason, "error");
  assert.deepEqual(t.builderVms.execs, []);
});

test("a builder that does not return in time: the core revokes the key, deletes its VMs and fails the build", {
  timeout: 30_000,
}, async () => {
  await seedTraces(20);
  let lent: SandboxBuildTools | undefined;
  const hung: SandboxBuilderPort = {
    async build(_request, tools) {
      lent = tools;
      await tools.vm.start({ egress: [], ttlS: 60 });
      return new Promise<never>(() => {});
    },
  };
  const waits: number[] = [];
  const build = await request();
  await runSandboxBuild(
    PROJECT_ID,
    { buildId: build.id },
    {
      ...jobDeps(hung),
      wait: async (ms) => {
        waits.push(ms);
      },
    },
  );
  assert.deepEqual(waits, [30 * 60_000]);
  const row = await buildRow(build.id);
  assert.equal(row.state, "failed");
  assert.equal(row.reason, "budget_reached");
  assert.deepEqual(await keysRevoked(), [true]);
  assert.deepEqual(t.builderVms.deleted, [t.builderVms.starts[0]?.vmRef]);
  // The loan is over: a late builder starts no VM.
  assert.ok(lent);
  await assert.rejects(lent.vm.start({ egress: [], ttlS: 60 }));
  assert.equal(t.builderVms.starts.length, 1);
});

test("the push key never reaches the stored log, and the builder's reason is added to it", async () => {
  await seedTraces(20);
  const loud: SandboxBuilderPort = {
    async build(_request, tools) {
      const key = await tools.pushKey();
      return {
        status: "failed",
        reason: "The agent's tests did not pass.",
        log: `pushing with ${key}\n`,
        spendUsd: 0.5,
        toolNotes: [],
      };
    },
  };
  const build = await request();
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, jobDeps(loud));
  const row = await buildRow(build.id);
  const { rows } = await t.client.query("select key_prefix from api_keys");
  assert.ok(!row.log.includes(rows[0].key_prefix), row.log);
  assert.match(row.log, /\[redacted\]/);
  assert.match(row.log, /The agent's tests did not pass\.$/);
  assert.equal(row.spend_usd, 0.5);
});

test("tool notes of tools the agent does not have are dropped", async () => {
  await seedTraces(20);
  const row = await fullBuild(
    builder({
      toolNotes: [...NOTES, { name: "drop_database", source: "code", notes: "Not a tool of it." }],
    }),
  );
  assert.deepEqual(row.tool_notes, NOTES);
});

test("without a builder the job fails the build with not_configured and makes no key", async () => {
  await seedTraces(20);
  const build = await request();
  await runSandboxBuild(
    PROJECT_ID,
    { buildId: build.id },
    { ...jobDeps(builder()), builder: null },
  );
  assert.equal((await buildRow(build.id)).reason, "not_configured");
  assert.deepEqual(await keysRevoked(), []);
});

test("a ready build keeps who hears of its end: the Slack step finds it, as before", async () => {
  await seedTraces(20);
  const deps = drainDeps();
  const build = await requestBuild(
    {
      projectId: PROJECT_ID,
      codeAgentId: t.codeAgentId,
      commitSha: SHA,
      trigger: "manual",
      notify: { kind: "dm", userId: "user_ana" },
    },
    { builds: deps.builds, agentKeyOf: deps.agentKeyOf, traces: deps.traces, queue: deps.queue },
  );
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, jobDeps(builder()));
  await prepare((await buildRow(build.id)).sandbox_version_id);
  await advanceBuilds(drainDeps());
  await advanceBuilds(drainDeps());
  const due = await createDrizzleBuildStore(t.db).toNotify(10);
  assert.deepEqual(
    due.map((b) => [b.id, b.state, b.notify]),
    [[build.id, "ready", { kind: "dm", userId: "user_ana" }]],
  );
});

test("Build again without a builder is refused with builder_unavailable and makes no build row", async () => {
  await t.client.query("update code_agents set sandbox_path = 'simulated'");
  await seedTraces(20);
  const started = await startSandboxBuild(
    PROJECT_ID,
    t.codeAgentId,
    { available: () => false },
    t.db,
  );
  assert.deepEqual(started, { ok: false, reason: "builder_unavailable" });
  const { rows } = await t.client.query("select count(*)::int as n from sandbox_builds");
  assert.equal(rows[0].n, 0);
});

test("Build again with a code agent id that is not a UUID finds no agent, and does not throw", async () => {
  const started = await startSandboxBuild(
    PROJECT_ID,
    "not-a-uuid",
    { available: () => true },
    t.db,
  );
  assert.deepEqual(started, { ok: false, reason: "not_simulated" });
});

test("a running build job is live while its builder phase is within its time, so the reaper spares it", async () => {
  const insertBuild = async (state: string, phase: string | null, minutesAgo: number) => {
    const { rows } = await t.client.query(
      `insert into sandbox_builds (project_id, code_agent_id, commit_sha, trigger, state, phase, started_at, phase_at)
       values ($1, $2, $3, 'manual', $4, $5, now() - make_interval(mins => $6), now() - make_interval(mins => $6))
       returning id`,
      [PROJECT_ID, t.codeAgentId, SHA, state, phase, minutesAgo],
    );
    const { rows: jobs } = await t.client.query(
      `insert into jobs (project_id, kind, status, payload, started_at)
       values ($1, 'repository_sandbox_build', 'running', $2, now() - make_interval(mins => $3))
       returning id`,
      [PROJECT_ID, JSON.stringify({ buildId: rows[0].id }), minutesAgo],
    );
    return jobs[0].id as string;
  };
  const live = await insertBuild("building", "builder", 20);
  await insertBuild("building", "builder", 40);
  await insertBuild("failed", null, 20);

  const since = new Date(Date.now() - 35 * 60_000);
  assert.deepEqual(await liveBuildJobIds(t.db, since), [live]);
});

/** The push pipeline of the core in process, on the test's database and bundle store. */
function pipeline(): PushPipelineDeps {
  return {
    offForAll: () => sandboxesOffForAll({ config: ON, port: undefined, edition: "Ratel OSS" }),
    enabled: (projectId) =>
      sandboxesEnabledForProject(projectId, { config: ON, port: undefined, edition: "Ratel OSS" }),
    organizationIdOf: async () => ORGANIZATION_ID,
    versions: () => createDrizzleVersionStore(t.db),
    bundles: () => bundles,
    limits: () => createInMemoryUsageLimits(),
    providerConfigured: () => true,
    onUploaded: async () => {},
  };
}

/** The job's deps for a builder that pushes in process, with no VM provider. */
function inProcessDeps(port: SandboxBuilderPort): BuildJobDeps {
  return {
    ...jobDeps(port),
    vms: null,
    pushVersion: (projectId, version) => pushVersionInProcess(projectId, version, pipeline()),
  };
}

test("a builder that uses no VM and no push key gets neither; its in-process push is the build's version", async () => {
  await seedTraces(20);
  const asked: string[] = [];
  const port: SandboxBuilderPort = {
    uses: { vm: false, pushKey: false },
    async build(_request, tools) {
      await tools.pushKey().catch(() => asked.push("key refused"));
      await tools.vm.start({ egress: [], ttlS: 60 }).catch(() => asked.push("vm refused"));
      await tools.pushVersion?.({
        config: CONFIG,
        bundle: bundleInfo(BUNDLE),
        body: (async function* () {
          yield BUNDLE;
        })(),
      });
      return { status: "succeeded", log: "built elsewhere\n", spendUsd: 0, toolNotes: NOTES };
    },
  };
  const build = await request();
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, inProcessDeps(port));
  assert.deepEqual(asked, ["key refused", "vm refused"]);
  assert.deepEqual(await keysRevoked(), [], "no push key was made");
  assert.deepEqual(t.builderVms.starts, []);
  const row = await buildRow(build.id);
  assert.equal(row.phase, "image", JSON.stringify(row.reason));
  const { rows } = await t.client.query("select api_key_id from sandbox_versions where id = $1", [
    row.sandbox_version_id,
  ]);
  assert.deepEqual(rows, [{ api_key_id: null }]);
  await prepare(row.sandbox_version_id);
  await advanceBuilds(drainDeps());
  await advanceBuilds(drainDeps());
  assert.equal((await buildRow(build.id)).state, "ready");
});

test("an in-process push of a pull request build is never a version that runs by name", async () => {
  await seedTraces(20);
  const build = await request();
  await t.client.query("update sandbox_builds set pull_request = 12 where id = $1", [build.id]);
  const seen: unknown[] = [];
  const port: SandboxBuilderPort = {
    uses: { vm: false, pushKey: false },
    async build(_request, tools) {
      await tools.pushVersion?.({
        config: CONFIG,
        bundle: bundleInfo(BUNDLE),
        body: (async function* () {
          yield BUNDLE;
        })(),
      });
      // The image can be ready before the builder returns, so before the build names the version.
      await t.client.query("update sandbox_versions set status = 'ready'");
      seen.push(await createDrizzleVersionStore(t.db).newestReady(PROJECT_ID, CONFIG.name));
      return { status: "succeeded", log: "", spendUsd: 0, toolNotes: NOTES };
    },
  };
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, inProcessDeps(port));
  assert.deepEqual(seen, [null]);
  const listed = await createDrizzleVersionStore(t.db).list(PROJECT_ID, 5);
  assert.deepEqual(
    listed.map(({ onlyById, origin }) => [onlyById, origin?.pullRequest]),
    [[true, 12]],
  );
});

test("Ratel Cloud builds: from upload to a ready local version, with no request to the install", async () => {
  await seedTraces(20);
  const cloud = await startFakeRatelCloudServer();
  try {
    cloud.services = { vms: true, builds: true, simulate: true };
    cloud.buildOutcome = { ...cloud.buildOutcome, bundle: BUNDLE, config: CONFIG };
    const port = remoteBuilder(cloud);
    const build = await request();
    await runSandboxBuild(PROJECT_ID, { buildId: build.id }, inProcessDeps(port));
    const row = await buildRow(build.id);
    assert.equal(row.phase, "image", row.log);
    await prepare(row.sandbox_version_id);
    await advanceBuilds(drainDeps());
    await advanceBuilds(drainDeps());
    const ready = await buildRow(build.id);
    assert.equal(ready.state, "ready", JSON.stringify(ready.reason));
    assert.equal(ready.spend_usd, 1.25);
    assert.deepEqual(await keysRevoked(), []);
    // Every request went from the install to Cloud; Cloud got no address of the install.
    const hosts = new Set(cloud.requests.map((r) => r.host.replace(/:\d+$/, "")));
    assert.deepEqual([...hosts].sort(), ["127.0.0.1", "uploads.ratel-cloud.test"]);
    const sent = cloud.requests.map((r) => (r.json ? JSON.stringify(r.json) : "")).join("");
    assert.ok(!sent.includes("ratel.example"), "Cloud never gets the address of the install");
    assert.deepEqual(cloud.violations, []);
  } finally {
    await cloud.close();
  }
});

test("a Ratel Cloud rebuild whose config names another sandbox lands on the code agent's sandbox", async () => {
  await seedTraces(20);
  const good = await fullBuild();
  assert.equal(good.state, "ready");
  const cloud = await startFakeRatelCloudServer();
  try {
    cloud.services = { vms: true, builds: true, simulate: true };
    const renamed = { ...CONFIG, name: "support-agent-2" };
    cloud.buildOutcome = { ...cloud.buildOutcome, bundle: BUNDLE, config: renamed };
    const build = await request();
    await runSandboxBuild(PROJECT_ID, { buildId: build.id }, inProcessDeps(remoteBuilder(cloud)));
    const row = await buildRow(build.id);
    assert.equal(row.phase, "image", row.log);
    assert.equal(await sandboxNameOf(row.sandbox_version_id), "support-agent");
    assert.match(row.log, /support-agent-2/);
    assert.equal(await versionsOf("support-agent-2"), 0);
  } finally {
    await cloud.close();
  }
});

test("a first build next to a hand-pushed sandbox of the default name succeeds", async () => {
  await seedTraces(20);
  // A person pushed the sandbox `support` (the default name of the agent `support`) by hand.
  await pushVersionInProcess(PROJECT_ID, bundled({ ...CONFIG, name: "support" }), pipeline());
  const cloud = await startFakeRatelCloudServer();
  try {
    cloud.services = { vms: true, builds: true, simulate: true };
    cloud.buildOutcome = { ...cloud.buildOutcome, bundle: BUNDLE, config: CONFIG };
    const build = await request();
    await runSandboxBuild(PROJECT_ID, { buildId: build.id }, inProcessDeps(remoteBuilder(cloud)));
    const row = await buildRow(build.id);
    assert.equal(row.phase, "image", row.log);
    assert.equal(await sandboxNameOf(row.sandbox_version_id), "support");
  } finally {
    await cloud.close();
  }
});

test("a first key push to a hand-pushed sandbox is the code agent's version", async () => {
  await seedTraces(20);
  await pushVersionInProcess(PROJECT_ID, bundled(CONFIG), pipeline());
  const build = await request();
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, jobDeps(builder()));
  const row = await buildRow(build.id);
  assert.equal(row.phase, "image", row.log);
  assert.equal(await sandboxNameOf(row.sandbox_version_id), CONFIG.name);
});

test("a build cannot overwrite a sandbox that a build of another code agent linked", async () => {
  await seedTraces(20);
  // Another code agent's build linked a version of the sandbox `support` (this agent's default).
  const theirs = await pushVersionInProcess(
    PROJECT_ID,
    bundled({ ...CONFIG, name: "support" }),
    pipeline(),
  );
  const { rows: agents } = await t.client.query(
    `insert into code_agents (project_id, repository_id, folder, language, name, entry_point, framework, detected_at_sha, status)
     values ($1, 4242, 'agents/billing', 'typescript', 'billing', 'src/agent.ts', 'anthropic-sdk', $2, 'detected')
     returning id`,
    [PROJECT_ID, SHA],
  );
  await t.client.query(
    `insert into sandbox_builds (project_id, code_agent_id, commit_sha, trigger, state, sandbox_version_id)
     values ($1, $2, $3, 'manual', 'ready', $4)`,
    [PROJECT_ID, agents[0].id, SHA, theirs.versionId],
  );
  // A key push to it is withdrawn.
  const keyPush = builder({
    onPush: async (key) => void (await push(key, { ...CONFIG, name: "support" })),
  });
  const refused = await request();
  await runSandboxBuild(PROJECT_ID, { buildId: refused.id }, jobDeps(keyPush));
  const failed = await buildRow(refused.id);
  assert.equal(failed.reason, "wrong_sandbox");
  // A Ratel Cloud build that names it lands on a sandbox of this code agent's own.
  const cloud = await startFakeRatelCloudServer();
  try {
    cloud.services = { vms: true, builds: true, simulate: true };
    cloud.buildOutcome = {
      ...cloud.buildOutcome,
      bundle: BUNDLE,
      config: { ...CONFIG, name: "support" },
    };
    const build = await request();
    await runSandboxBuild(PROJECT_ID, { buildId: build.id }, inProcessDeps(remoteBuilder(cloud)));
    const row = await buildRow(build.id);
    assert.equal(row.phase, "image", row.log);
    const name = await sandboxNameOf(row.sandbox_version_id);
    assert.notEqual(name, "support");
    assert.match(name ?? "", /^support-[a-z0-9]+$/);
  } finally {
    await cloud.close();
  }
  const { rows } = await t.client.query(
    "select v.id from sandbox_versions v join sandboxes s on s.id = v.sandbox_id where s.name = 'support' and v.status <> 'failed'",
  );
  assert.deepEqual(
    rows.map((r: { id: string }) => r.id),
    [theirs.versionId],
  );
});

async function sandboxNameOf(versionId: string | null): Promise<string | null> {
  const { rows } = await t.client.query(
    "select s.name from sandbox_versions v join sandboxes s on s.id = v.sandbox_id where v.id = $1",
    [versionId],
  );
  return rows[0]?.name ?? null;
}

async function versionsOf(name: string): Promise<number> {
  const { rows } = await t.client.query(
    "select v.id from sandbox_versions v join sandboxes s on s.id = v.sandbox_id where s.name = $1",
    [name],
  );
  return rows.length;
}

test("a later build of a code agent keeps the sandbox of its earlier build: a key push to another name is withdrawn", async () => {
  await seedTraces(20);
  const good = await fullBuild();
  assert.equal(good.state, "ready");
  const renamed = builder({
    onPush: async (key) => void (await push(key, { ...CONFIG, name: "renamed-agent" })),
  });
  const build = await request();
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, jobDeps(renamed));
  const row = await buildRow(build.id);
  assert.equal(row.state, "failed");
  assert.equal(row.reason, "wrong_sandbox");
  assert.match(row.log, /renamed-agent/);
  const { rows } = await t.client.query(
    "select status from sandbox_versions where api_key_id = $1",
    [row.build_key_id],
  );
  assert.deepEqual(rows, [{ status: "failed" }]);
});

test("a build may push again to its own sandbox after an earlier build of it failed", async () => {
  await seedTraces(20);
  const stopped = await fullBuild(builder({ status: "over_budget", spendUsd: 5.2 }));
  assert.equal(stopped.reason, "budget_reached");
  const good = await fullBuild();
  assert.equal(good.state, "ready", JSON.stringify(good.reason));
});

test("an in-process push that fails after its version is made leaves no version in use", async () => {
  await seedTraces(20);
  const cloud = await startFakeRatelCloudServer();
  try {
    cloud.services = { vms: true, builds: true, simulate: true };
    cloud.buildOutcome = { ...cloud.buildOutcome, bundle: BUNDLE, config: CONFIG };
    const failing: PushPipelineDeps = {
      ...pipeline(),
      onUploaded: async () => {
        throw new Error("after was called outside a request scope");
      },
    };
    const deps: BuildJobDeps = {
      ...inProcessDeps(remoteBuilder(cloud)),
      pushVersion: (projectId, version) => pushVersionInProcess(projectId, version, failing),
    };
    const build = await request();
    await runSandboxBuild(PROJECT_ID, { buildId: build.id }, deps);
    const row = await buildRow(build.id);
    assert.equal(row.state, "failed");
    const { rows } = await t.client.query("select status from sandbox_versions");
    assert.deepEqual(rows, [{ status: "failed" }]);
  } finally {
    await cloud.close();
  }
});

/** A version of `config` with the test bundle, for `pushVersionInProcess`. */
function bundled(config: Record<string, unknown>) {
  return {
    config,
    bundle: bundleInfo(BUNDLE),
    body: (async function* () {
      yield BUNDLE;
    })(),
  };
}

test("a build that Ratel Cloud refuses fails with a reason and a log that name the code", async () => {
  await seedTraces(20);
  const cloud = await startFakeRatelCloudServer();
  try {
    cloud.services = { vms: true, builds: true, simulate: true };
    const cases = [
      ["service_off", "service_off"],
      ["quota_exceeded", "quota_exceeded"],
      ["budget_exceeded", "budget_reached"],
    ] as const;
    for (const [code, reason] of cases) {
      cloud.intercept = (r) => (r.endpoint === "startBuild" ? fail(code) : undefined);
      const build = await request();
      await runSandboxBuild(PROJECT_ID, { buildId: build.id }, inProcessDeps(remoteBuilder(cloud)));
      const row = await buildRow(build.id);
      assert.equal(row.state, "failed", code);
      assert.equal(row.reason, reason, code);
      assert.match(row.log, new RegExp(`Ratel Cloud refused the build \\(${code}\\)`));
      assert.match(REASON_TEXT[row.reason as BuildReason], /Ratel Cloud/);
    }
  } finally {
    await cloud.close();
  }
});

function remoteBuilder(cloud: FakeRatelCloudServer): SandboxBuilderPort {
  return createRemoteSandboxBuilder({
    client: createRatelCloudClient({
      apiKey: cloud.apiKey,
      baseUrl: cloud.url,
      fetch: cloud.fetch,
      retryMs: 1,
    }),
    packRepository,
    pollMs: 1,
  });
}

/** A build in phase `image` whose version is ready: the next drain run starts its replay. */
async function buildAtImage() {
  await seedTraces(20);
  const build = await request();
  await runSandboxBuild(PROJECT_ID, { buildId: build.id }, jobDeps(builder()));
  await prepare((await buildRow(build.id)).sandbox_version_id);
  return build;
}

test("two drain runs at the same time start the replay runs of a build one time", async () => {
  const build = await buildAtImage();
  const runner = replay();
  await Promise.all([advanceBuilds(drainDeps(runner)), advanceBuilds(drainDeps(runner))]);
  assert.equal(runner.started, 20);
  const row = await buildRow(build.id);
  assert.equal(row.phase, "replay");
  assert.deepEqual(
    row.replay.map((c: { runId: string }) => c.runId).sort(),
    Array.from({ length: 20 }, (_, i) => `run-${i + 1}`).sort(),
  );
});

test("a drain run that stops after it took the replay: the build waits, then another run starts the replay again", async () => {
  const build = await buildAtImage();
  // The worker stops at its third run: it holds the replay and recorded no run.
  const stopped = replay();
  const start = stopped.start;
  stopped.start = async (...args) => {
    if (stopped.started === 2) throw new Error("the worker stopped");
    return start(...args);
  };
  await advanceBuilds(drainDeps(stopped));
  const held = await buildRow(build.id);
  assert.deepEqual([held.state, held.phase, held.replay], ["building", "replay", null]);

  // Before the hold ends, a drain run starts no run and does not end the build.
  const runner = replay();
  const at = (ms: number) => ({ ...drainDeps(runner), now: () => new Date(NOW.getTime() + ms) });
  assert.deepEqual(await advanceBuilds(at(REPLAY_START_HOLD_MS)), {
    queued: 0,
    ready: 0,
    failed: 0,
  });
  assert.equal(runner.started, 0);
  assert.equal((await buildRow(build.id)).state, "building");

  // After it, one of two drain runs takes the replay and starts the runs.
  await Promise.all([
    advanceBuilds(at(REPLAY_START_HOLD_MS + 1)),
    advanceBuilds(at(REPLAY_START_HOLD_MS + 1)),
  ]);
  assert.equal(runner.started, 20);
  assert.equal((await buildRow(build.id)).replay.length, 20);
  assert.deepEqual(await advanceBuilds(at(REPLAY_START_HOLD_MS + 2)), {
    queued: 0,
    ready: 1,
    failed: 0,
  });
  assert.equal((await buildRow(build.id)).faithfulness, 19 / 20);
});

test("a drain run that lost its hold on the replay does not write its runs over the newer ones", async () => {
  const build = await buildAtImage();
  const builds = createDrizzleBuildStore(t.db);
  const later = new Date(NOW.getTime() + REPLAY_START_HOLD_MS + 1);
  assert.equal(await builds.claimReplay(build.id, NOW, NOW), true);
  assert.equal(await builds.claimReplay(build.id, later, NOW), false, "the hold is not over");
  assert.equal(await builds.claimReplay(build.id, later, later), true);
  const lost = [{ traceId: "a", input: null, expected: [], runId: "run-lost" }];
  const kept = [{ traceId: "a", input: null, expected: [], runId: "run-kept" }];
  assert.equal(await builds.recordReplay(build.id, NOW, lost), false);
  assert.equal(await builds.recordReplay(build.id, later, kept), true);
  assert.deepEqual((await buildRow(build.id)).replay, kept);
  assert.equal(await builds.claimReplay(build.id, later, later), false, "the runs are recorded");
});
