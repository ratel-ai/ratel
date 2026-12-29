import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import type { UsageLimitValues } from "@/lib/contracts/usage-limits";
import { createInMemoryUsageLimits } from "@/lib/contracts/usage-limits.fake";
import { createDrizzleBuildStore as createImageBuildStore } from "@/lib/views/sandboxes/adapters/drizzle-build-store";
import { createDrizzleSecretStore } from "@/lib/views/sandboxes/adapters/drizzle-secret-store";
import { createDrizzleVersionStore } from "@/lib/views/sandboxes/adapters/drizzle-version-store";
import { createDrizzleVmStore } from "@/lib/views/sandboxes/adapters/drizzle-vm-store";
import { createLocalBundleStore } from "@/lib/views/sandboxes/adapters/local-bundle-store";
import { runImageBuild } from "@/lib/views/sandboxes/image-build-job";
import type { ExecResult } from "@/lib/views/sandboxes/ports/sandbox-provider";
import { scriptAgent } from "@/lib/views/sandboxes/tests/fake-agent";
import { createFakeProvider, type FakeProvider } from "@/lib/views/sandboxes/tests/fake-provider";
import { createSandboxDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/sandboxes/tests/support";
import { createDrizzleBuildStore } from "../builder/adapters/drizzle";
import { createDrizzleCodeAgentStore } from "../code-agents/adapters/drizzle-store";
import { FakeGitHubApp } from "../github/fake";
import { recordPushedCommit } from "../store";
import { sourceBuildFacts, sourceBuildReads } from "./adapters/drizzle";
import {
  MAX_SOURCE_LOG_CHARS,
  runSourceBuild,
  type SourceBuildDeps,
  startSourceBuild,
} from "./build";

/**
 * A source build (`Build on Ratel`) on PGlite: the fake GitHub App gives the repository at the
 * commit, the image job runs `docker build` in a prepare VM of the fake provider, then the
 * snapshot and the smoke check of the existing pipeline.
 */
const SHA = "a".repeat(40);
const INSTALLATION = 7;
const REPOSITORY = 4242;
const SEALING = Buffer.alloc(32, 9);
const RATEL_YAML = `name: support\ninput:\n  example: { message: "Where is order 7?" }\n`;
const FILES = {
  "agents/support/Dockerfile": 'FROM node:22-slim\nCMD ["node", "server.js"]\n',
  "agents/support/server.js": "// the agent\n",
  "agents/support/ratel.yaml": RATEL_YAML,
  "README.md": "# acme\n",
};

type Script = { build?: "ok" | "fail" | "hang"; output?: string };

let t: {
  // biome-ignore lint/suspicious/noExplicitAny: a test reads the rows as they are
  client: any;
  // biome-ignore lint/suspicious/noExplicitAny: PGlite stands in for the Postgres client
  db: any;
  codeAgentId: string;
  app: FakeGitHubApp;
  vms: FakeProvider;
  queued: string[];
  ended: string[];
};

beforeEach(async () => {
  const { client, db } = await createSandboxDb();
  await client.query(
    `insert into project_repositories (project_id, repository_id, full_name, installation_id, default_branch, linked_by) values ($1, $2, 'acme/agents', $3, 'main', 'user_ana')`,
    [PROJECT_ID, REPOSITORY, INSTALLATION],
  );
  t = {
    client,
    db,
    codeAgentId: "",
    app: new FakeGitHubApp().addRepository(INSTALLATION, {
      id: REPOSITORY,
      fullName: "acme/agents",
      defaultBranch: "main",
      private: true,
      commits: { [SHA]: FILES },
    }),
    vms: createFakeProvider(),
    queued: [],
    ended: [],
  };
  t.codeAgentId = await seedAgent("agents/support/ratel.yaml");
});

async function seedAgent(configPath: string | null): Promise<string> {
  await createDrizzleCodeAgentStore(t.db).save(
    { projectId: PROJECT_ID, repositoryId: REPOSITORY, sha: SHA, now: new Date() },
    [
      {
        folder: "agents/support",
        language: "typescript",
        status: "detected",
        manual: {},
        fields: {
          name: "Support Agent",
          entryPoint: "server.js",
          framework: "anthropic-sdk",
          model: null,
          prompts: [],
          tools: [],
          dockerfilePath: "agents/support/Dockerfile",
          configPath,
        },
      },
    ],
  );
  const { rows } = await t.client.query("select id from code_agents");
  return rows[0]?.id ?? "";
}

/** The fake VM answers `tar` and `docker build` as told; the agent script answers the rest. */
function script({ build = "ok", output = "Step 1/2 : FROM node:22-slim\n" }: Script = {}) {
  scriptAgent(t.vms);
  const agent = t.vms.onExec;
  t.vms.onExec = async (vm, request): Promise<ExecResult | undefined> => {
    const done = (exitCode: number, stdout = "", stderr = ""): ExecResult => ({
      exitCode,
      stdout,
      stderr,
      timedOut: false,
    });
    if (request.command.includes("tar -xzf")) return done(0);
    if (request.command.includes("rm -rf /home/user/source")) return done(0);
    if (request.command.includes("docker build")) {
      if (build === "hang") await new Promise((resolve) => setTimeout(resolve, 300));
      if (build === "fail") return done(1, output, "failed to solve: npm ci exited 1\n");
      return done(0, output);
    }
    return agent(vm, request);
  };
}

function deps(
  over: { limits?: Partial<UsageLimitValues>; deadlineMs?: number } = {},
): SourceBuildDeps & { limits: ReturnType<typeof createInMemoryUsageLimits> } {
  const bundles = createLocalBundleStore(mkdtempSync(join(tmpdir(), "source-bundles-")));
  const limits = createInMemoryUsageLimits(over.limits);
  return {
    builds: createDrizzleBuildStore(t.db),
    ...sourceBuildReads(t.db),
    app: t.app,
    versions: createDrizzleVersionStore(t.db),
    bundles,
    limits,
    organizationIdOf: async () => ORGANIZATION_ID,
    recordCommit: async ({ versionId, ...commit }) => {
      await recordPushedCommit(
        {
          ...commit,
          baseSha: null,
          title: "",
          author: null,
          sandboxVersionId: versionId,
          diff: null,
          diffTruncated: false,
          source: "ratel_build",
        },
        t.db,
      );
    },
    buildImage: async (projectId, versionId) => {
      await runImageBuild(
        projectId,
        { versionId },
        {
          builds: createImageBuildStore(t.db),
          bundles,
          provider: t.vms,
          deploymentId: "test-deployment",
          secrets: createDrizzleSecretStore(t.db),
          vms: createDrizzleVmStore(t.db),
          limits,
          organizationIdOf: async () => ORGANIZATION_ID,
          callbackUrl: () => "https://ratel.example",
          sealingKey: () => ({ ok: true, key: SEALING }),
          enabled: async () => true,
          now: () => new Date(),
          every: () => () => {},
          ...(over.deadlineMs ? { deadlineMs: over.deadlineMs } : {}),
        },
      );
    },
    queue: async (_projectId, buildId) => {
      t.queued.push(buildId);
    },
    onEnd: async (build) => {
      t.ended.push(`${build.id}:${build.state}`);
    },
    now: () => new Date(),
  };
}

async function build(d: SourceBuildDeps, commitSha = SHA) {
  const { build } = await startSourceBuild(
    { projectId: PROJECT_ID, codeAgentId: t.codeAgentId, commitSha, trigger: "setup" },
    d,
  );
  await runSourceBuild(PROJECT_ID, { buildId: build.id }, d);
  const row = await d.builds.get(build.id);
  assert.ok(row);
  return row;
}

async function readyVersions(): Promise<number> {
  const { rows } = await t.client.query(
    "select count(*)::int as n from sandbox_versions where status = 'ready'",
  );
  return rows[0].n;
}

test("a source build makes a ready version from the commit through docker build, the snapshot and the smoke check", async () => {
  script();
  const d = deps();
  const row = await build(d);

  assert.equal(row.state, "ready");
  assert.equal(row.kind, "source");
  assert.ok(row.sandboxVersionId);
  const version = await d.versions.get(PROJECT_ID, row.sandboxVersionId);
  assert.equal(version?.status, "ready");
  assert.equal(version?.source, "ratel_build");
  assert.deepEqual(version?.git, { commit: SHA, dirty: false });
  assert.equal(version?.name, "support");
  assert.deepEqual(version?.config.image, {
    dockerfile: "agents/support/Dockerfile",
    context: "agents/support",
  });
  const commands = t.vms.execs.map((exec) => exec.command).join("\n");
  assert.match(
    commands,
    /docker build -f 'agents\/support\/Dockerfile' -t ratel-agent:\S+ '\.\/agents\/support'/,
  );
  assert.doesNotMatch(commands, /docker load/);
  assert.ok(t.vms.snapshots.size > 0, "the prepare VM became the snapshot");
  const purposes = t.vms.starts.map((start) => start.purpose);
  assert.deepEqual(purposes, ["prepare", "smoke"]);
  // Only the VM that runs `docker build` can need the size of a build.
  assert.deepEqual(
    t.vms.starts.map((start) => start.buildsSource ?? false),
    [true, false],
  );

  const { rows } = await t.client.query(
    "select source, sandbox_version_id, branch from repository_commits where sha = $1",
    [SHA],
  );
  assert.deepEqual(rows, [
    { source: "ratel_build", sandbox_version_id: version?.id, branch: "main" },
  ]);
  assert.deepEqual(t.ended, [`${row.id}:ready`], "the end queues the waiting checks again");
  const usage = d.limits.records.find((record) => record.kind === "sandbox_source_build");
  assert.equal(usage?.reference, row.id);
  assert.equal(typeof usage?.seconds, "number");
});

test("the version of a pull request build shows the branch, number and title its event named", async () => {
  script();
  const d = deps();
  const { build: started } = await startSourceBuild(
    {
      projectId: PROJECT_ID,
      codeAgentId: t.codeAgentId,
      commitSha: SHA,
      trigger: "pull_request",
      pullRequest: 12,
      branch: "fix/refund-once",
      pullRequestTitle: "Never refund an order twice",
    },
    d,
  );
  await runSourceBuild(PROJECT_ID, { buildId: started.id }, d);
  const row = await d.builds.get(started.id);
  assert.ok(row?.sandboxVersionId);
  const version = await d.versions.get(PROJECT_ID, row.sandboxVersionId);
  assert.deepEqual(version?.origin, {
    branch: "fix/refund-once",
    pullRequest: 12,
    pullRequestTitle: "Never refund an order twice",
  });
});

test("a push that moves the default branch to a built pull request commit makes its version run by name", async () => {
  script();
  const d = deps();
  const start = (trigger: string, branch: string, pullRequest: number | null) =>
    startSourceBuild(
      {
        projectId: PROJECT_ID,
        codeAgentId: t.codeAgentId,
        commitSha: SHA,
        trigger,
        branch,
        pullRequest,
      },
      d,
    );
  const { build: first } = await start("pull_request", "fix/refund", 12);
  await runSourceBuild(PROJECT_ID, { buildId: first.id }, d);
  const versionId = (await d.builds.get(first.id))?.sandboxVersionId;
  assert.ok(versionId);
  const name = (await d.versions.get(PROJECT_ID, versionId))?.name ?? "";
  assert.equal(await d.versions.newestReady(PROJECT_ID, name), null);
  // Another event of the pull request changes nothing.
  await start("pull_request", "fix/refund", 12);
  assert.equal(await d.versions.newestReady(PROJECT_ID, name), null);
  // A fast-forward merge: one commit is built one time, so main takes the build over.
  assert.equal((await start("push", "main", null)).reused, true);
  const merged = await d.versions.newestReady(PROJECT_ID, name);
  assert.equal(merged?.id, versionId);
  assert.deepEqual(merged?.origin, { branch: "main", pullRequest: null, pullRequestTitle: null });
});

test("a push that takes the build over while it stores its version makes that version run by name", async () => {
  script();
  const d = deps();
  const start = (trigger: string, branch: string, pullRequest: number | null) =>
    startSourceBuild(
      {
        projectId: PROJECT_ID,
        codeAgentId: t.codeAgentId,
        commitSha: SHA,
        trigger,
        branch,
        pullRequest,
      },
      d,
    );
  const { build: first } = await start("pull_request", "fix/refund", 12);
  // The build read its pull request already; the push to main comes before the version is there.
  const versions = {
    ...d.versions,
    create: async (...input: Parameters<typeof d.versions.create>) => {
      await start("push", "main", null);
      return d.versions.create(...input);
    },
  };
  await runSourceBuild(PROJECT_ID, { buildId: first.id }, { ...d, versions });
  const versionId = (await d.builds.get(first.id))?.sandboxVersionId ?? "";
  const version = await d.versions.get(PROJECT_ID, versionId);
  assert.deepEqual(version?.origin, { branch: "main", pullRequest: null, pullRequestTitle: null });
  assert.equal((await d.versions.newestReady(PROJECT_ID, version?.name ?? ""))?.id, versionId);
  const { rows } = await t.client.query("select branch from repository_commits where sha = $1", [
    SHA,
  ]);
  assert.deepEqual(rows, [{ branch: "main" }]);
});

test("a source build started by hand names no branch it does not know", async () => {
  script();
  const d = deps();
  const row = await build(d);
  assert.ok(row.sandboxVersionId);
  assert.equal((await d.versions.get(PROJECT_ID, row.sandboxVersionId))?.origin, null);
});

test("a second start at the same commit reuses the build", async () => {
  script();
  const d = deps();
  const first = await build(d);
  const again = await startSourceBuild(
    { projectId: PROJECT_ID, codeAgentId: t.codeAgentId, commitSha: SHA, trigger: "push" },
    d,
  );
  assert.equal(again.reused, true);
  assert.equal(again.build.id, first.id);
  assert.equal(t.queued.length, 1);
});

test("a Dockerfile that fails ends the build failed with build_failed and its output in the log", async () => {
  script();
  const good = await build(deps());
  const newer = "b".repeat(40);
  t.app = new FakeGitHubApp().addRepository(INSTALLATION, {
    id: REPOSITORY,
    fullName: "acme/agents",
    defaultBranch: "main",
    private: true,
    commits: { [newer]: FILES },
  });
  script({ build: "fail" });
  const row = await build(deps(), newer);

  assert.equal(row.state, "failed");
  assert.equal(row.reason, "build_failed");
  assert.match(row.log ?? "", /building the image failed with exit code 1/);
  assert.match(row.log ?? "", /npm ci exited 1/);
  assert.equal(await readyVersions(), 1, "the last ready version stays active");
  assert.equal(good.state, "ready");
});

test("a build over its time limit ends failed with timeout", async () => {
  script({ build: "hang" });
  const row = await build(deps({ deadlineMs: 100 }));
  assert.equal(row.state, "failed");
  assert.equal(row.reason, "timeout");
  assert.equal(await readyVersions(), 0);
});

test("a build over the organization's daily limit ends failed with build_limit_reached and starts no VM", async () => {
  script();
  const d = deps({ limits: { sandbox_org_source_builds_per_day: 1 } });
  assert.equal((await build(d)).state, "ready");
  const starts = t.vms.starts.length;
  const newer = "c".repeat(40);
  const row = await build(d, newer);
  assert.equal(row.state, "failed");
  assert.equal(row.reason, "build_limit_reached");
  assert.match(row.log ?? "", /sandbox_org_source_builds_per_day/);
  assert.equal(t.vms.starts.length, starts, "no VM started");
  assert.equal(await readyVersions(), 1);
});

test("the GitHub token never goes into a VM, and the stored log has a size limit", async () => {
  script({ output: "x".repeat(MAX_SOURCE_LOG_CHARS * 3) });
  const d = deps();
  const row = await build(d);
  assert.equal(row.state, "ready");
  const token = (await t.app.installationToken(INSTALLATION)).reveal();
  const prefix = token.replace(/_\d+$/, "");
  const written = t.vms.writes.map((write) => write.body.toString("latin1")).join("");
  const commands = t.vms.execs.map((exec) => exec.command).join("\n");
  assert.doesNotMatch(written + commands, new RegExp(prefix));
  assert.ok((row.log ?? "").length <= MAX_SOURCE_LOG_CHARS + 100);
  const version = await d.versions.get(PROJECT_ID, row.sandboxVersionId ?? "");
  assert.ok((version?.buildLog ?? "").length <= MAX_SOURCE_LOG_CHARS + 100);
});

test("with no ratel.yaml the build uses the rules of ratel push: the agent's folder, its Dockerfile and its name", async () => {
  await t.client.query("delete from code_agents");
  t.codeAgentId = await seedAgent(null);
  script();
  const d = deps();
  const row = await build(d);
  assert.equal(row.state, "ready");
  const version = await d.versions.get(PROJECT_ID, row.sandboxVersionId ?? "");
  assert.equal(version?.name, "support-agent");
  assert.deepEqual(version?.config.image, {
    dockerfile: "agents/support/Dockerfile",
    context: "agents/support",
  });
  assert.deepEqual(version?.config.input, { example: {} });
});

test("the build that decides is one that still runs, of any agent, then a failed one", async () => {
  const facts = async () => {
    const read = await sourceBuildFacts(t.db)(PROJECT_ID, REPOSITORY, SHA);
    return read.mode === "ratel_build" ? (read.build?.state ?? null) : read.mode;
  };
  await t.client.query(
    `insert into code_agents (project_id, repository_id, folder, language, name, entry_point,
       framework, detected_at_sha, status)
     values ($1, $2, 'agents/billing', 'typescript', 'Billing', 'a.ts', 'none', $3, 'detected')`,
    [PROJECT_ID, REPOSITORY, SHA],
  );
  await t.client.query(
    "update code_agents set sandbox_path = 'image', image_source = 'ratel_build'",
  );
  assert.equal(await facts(), null);
  const { rows } = await t.client.query("select id from code_agents order by folder");
  let minute = 0;
  const build = (agent: number, state: string) =>
    t.client.query(
      `insert into sandbox_builds (project_id, code_agent_id, commit_sha, trigger, kind, state, created_at)
       values ($1, $2, $3, 'pull_request', 'source', $4, now() + $5 * interval '1 minute')`,
      [PROJECT_ID, rows[agent]?.id, SHA, state, minute++],
    );
  await build(0, "building");
  await build(1, "ready");
  assert.equal(await facts(), "building");
  await t.client.query("update sandbox_builds set state = 'failed' where state = 'building'");
  assert.equal(await facts(), "failed");
  await build(0, "ready");
  assert.equal(await facts(), "ready", "only the newest build of an agent counts");
});
