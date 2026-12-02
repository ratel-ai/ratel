/**
 * `Build on Ratel` from end to end, on one migrated PGlite and the module's real services and
 * stores. GitHub is the in-memory `FakeGitHubApp`, with the demo repository
 * `ratel-demo/echo-agents`: one small HTTP agent (busybox, `nc`) with its Dockerfile and its
 * `ratel.yaml`. The image is built with `docker build` in a VM of the local Docker provider when
 * Docker answers, else the fake provider answers the Docker commands (`--no-docker`). Nothing calls
 * a model, and no secret or key is printed.
 *
 *   cd web && LOG_LEVEL=warn npx tsx scripts/demo-build-on-ratel.mts [--no-docker]
 *
 * `DEMO_STEP_PAUSE_MS=<ms>` pauses after each step, and `DEMO_PAUSE_MS=<ms>` after each PR
 * comment, for a recording. The exit code is 1 on a FAIL.
 *
 * Steps: the `New sandbox` choice, the wizard's Sandbox step (`Build on Ratel`), the first build,
 * a run of the ready version, a pull request (the comment while Ratel builds, then the
 * before/after), a pull request from a fork.
 */
import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInMemoryUsageLimits } from "@/lib/contracts/usage-limits.fake";
import { REPOSITORY_BEFORE_AFTER_JOB } from "@/lib/jobs/kinds";
import { NEW_SANDBOX_WORDS, sandboxCreateEntry } from "@/lib/console/sandboxes/entry-words";
import { generateApiKey } from "@/lib/platform/api-keys";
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
import { type BeforeAfterDeps, runBeforeAfter } from "@/lib/views/repositories/before-after/check";
import { advanceChecks } from "@/lib/views/repositories/before-after/drain";
import { compareRun, evalRuns, evalTargets } from "@/lib/views/repositories/before-after/evals";
import { postComment } from "@/lib/views/repositories/before-after/post";
import {
  checkStore,
  commitFacts,
  queueBeforeAfter,
  resumeWaitingChecks,
} from "@/lib/views/repositories/before-after/store";
import { createDrizzleBuildStore } from "@/lib/views/repositories/builder/adapters/drizzle";
import { getSandboxBuild } from "@/lib/views/repositories/builder/build-page";
import { buildStages } from "@/lib/views/repositories/builder/domain/stages";
import { createDrizzleCodeAgentStore } from "@/lib/views/repositories/code-agents/adapters/drizzle-store";
import { FakeGitHubApp, type FakeRepository } from "@/lib/views/repositories/github/fake";
import { type ReceiveDeps, receiveWebhook } from "@/lib/views/repositories/receive";
import { type RepositorySetupDeps, setImageSource } from "@/lib/views/repositories/setup/index";
import {
  revokeProjectKey,
  setCiKeyId,
  setSetupPullRequestUrl,
  setupCodeAgent,
  setupCodeAgents,
  setupHeldElsewhere,
  setupLink,
  storeImageSource,
  storeSandboxPath,
} from "@/lib/views/repositories/setup/store";
import {
  ratelBuildAgents,
  sourceBuildFacts,
  sourceBuildReads,
} from "@/lib/views/repositories/source-build/adapters/drizzle";
import {
  runSourceBuild,
  type SourceBuildDeps,
  startSourceBuild,
} from "@/lib/views/repositories/source-build/build";
import { proposedImageSource } from "@/lib/views/repositories/source-build/image-source";
import { sourceBuildOnChange } from "@/lib/views/repositories/source-build/triggers";
import * as store from "@/lib/views/repositories/store";
import type { SandboxVersionSummary } from "@/lib/views/sandboxes";
import { createDrizzleBuildStore as createImageBuildStore } from "@/lib/views/sandboxes/adapters/drizzle-build-store";
import { createDrizzleRunStore } from "@/lib/views/sandboxes/adapters/drizzle-run-store";
import { createDrizzleSecretStore } from "@/lib/views/sandboxes/adapters/drizzle-secret-store";
import { createDrizzleVersionStore } from "@/lib/views/sandboxes/adapters/drizzle-version-store";
import { createDrizzleVmStore } from "@/lib/views/sandboxes/adapters/drizzle-vm-store";
import { createLocalBundleStore } from "@/lib/views/sandboxes/adapters/local-bundle-store";
import { createLocalDockerProvider } from "@/lib/views/sandboxes/adapters/local-docker-provider";
import { runImageBuild } from "@/lib/views/sandboxes/image-build-job";
import type { ExecResult, SandboxProvider } from "@/lib/views/sandboxes/ports/sandbox-provider";
import { type RunDeps, startRun } from "@/lib/views/sandboxes/runs";
import { scriptAgent } from "@/lib/views/sandboxes/tests/fake-agent";
import { createFakeProvider } from "@/lib/views/sandboxes/tests/fake-provider";

// ---------------------------------------------------------------------------------------------
// The demo's world: one organization, one project, one person, one GitHub installation.

const USER = "user_ana";
const INSTALLATION = 4711;
const REPOSITORY = { id: 90_211, fullName: "ratel-demo/echo-agents" };
const FOLDER = "agents/echo-agent";
/** The webhook secret of the demo App: made here, never printed. */
const WEBHOOK_SECRET = randomUUID();
const ORIGIN = "https://app.ratel.sh";
const SEALING = Buffer.alloc(32, 7);
const DEPLOYMENT = `demo-bor-${randomUUID().slice(0, 6)}`;
const useDocker =
  !process.argv.includes("--no-docker") &&
  spawnSync("docker", ["info", "--format", "{{.ID}}"], { timeout: 15_000 }).status === 0;

/** Reads one HTTP request on stdin (`nc -e`) and answers it: health, or the run. */
const HANDLE_SH = `read -r method path proto
len=0
while IFS= read -r line; do
  line=$(printf '%s' "$line" | tr -d '\\r')
  [ -z "$line" ] && break
  case "$line" in [Cc]ontent-[Ll]ength:*) len=$(printf '%s' "\${line#*:}" | tr -d ' ') ;; esac
done
body=""
[ "$len" -gt 0 ] && body=$(head -c "$len")
case "$path" in
  /ratel/health) out='{"ok":true}' ;;
  /ratel/run) out=$(printf '%s' "$body" | sh /agent/answer.sh) ;;
  *) out='{}' ;;
esac
size=$(printf '%s' "$out" | wc -c | tr -d ' ')
printf 'HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\nContent-Length: %s\\r\\nConnection: close\\r\\n\\r\\n%s' "$size" "$out"
`;
const answerSh = (reply: string) => `cat > /dev/null
printf '{"output":{"reply":"${reply}"}}'
`;
const DOCKERFILE = `FROM busybox:1.37
COPY handle.sh answer.sh /agent/
EXPOSE 8080
CMD ["sh", "-c", "exec nc -lk -p \\"\${PORT:-8080}\\" -e sh /agent/handle.sh"]
`;
const RATEL_YAML = `name: echo-agent
run:
  mode: http
  port: 8080
  timeoutSeconds: 60
input:
  example: { message: "Where is my order A100?" }
`;

const FILES: Record<string, string> = {
  "README.md": "# Echo agents\n",
  [`${FOLDER}/Dockerfile`]: DOCKERFILE,
  [`${FOLDER}/ratel.yaml`]: RATEL_YAML,
  [`${FOLDER}/handle.sh`]: HANDLE_SH,
  [`${FOLDER}/answer.sh`]: answerSh("Your order A100 has shipped."),
};

/** A commit sha from its files and its parent, as git makes one from its content. */
const shaOf = (files: Record<string, string>, parent: string) =>
  createHash("sha1").update(parent).update(JSON.stringify(files)).digest("hex");

const S0 = shaOf(FILES, "");
const repository: FakeRepository = {
  id: REPOSITORY.id,
  fullName: REPOSITORY.fullName,
  defaultBranch: "main",
  private: true,
  branches: { main: S0 },
  commits: { [S0]: FILES },
};
const github = new FakeGitHubApp().addRepository(INSTALLATION, repository);

let client: Awaited<ReturnType<typeof createEvalsDb>>["client"];
// biome-ignore lint/suspicious/noExplicitAny: the drizzle database of `createEvalsDb`
let db: any;

// ---------------------------------------------------------------------------------------------
// Output.

const out = (line = "") => process.stdout.write(`${line}\n`);
const bold = (text: string) => `\x1b[1m${text}\x1b[0m`;
const dim = (text: string) => `\x1b[2m${text}\x1b[0m`;
const green = (text: string) => `\x1b[32m${text}\x1b[0m`;
const red = (text: string) => `\x1b[31m${text}\x1b[0m`;
const results: Array<{ step: string; ok: boolean; note: string }> = [];
const PAUSE_MS = Number(process.env.DEMO_PAUSE_MS ?? 0);
const STEP_PAUSE_MS = Number(process.env.DEMO_STEP_PAUSE_MS ?? 0);
const pause = (ms = PAUSE_MS) => new Promise((resolve) => setTimeout(resolve, ms));

function section(n: number, title: string) {
  out();
  out(bold(`━━ ${n}. ${title} ${"━".repeat(Math.max(0, 80 - title.length))}`));
}
const fact = (label: string, value: unknown) =>
  out(`   ${label.padEnd(24)} ${typeof value === "string" ? value : JSON.stringify(value)}`);
const note = (text: string) => out(dim(`   ${text}`));
async function verdict(step: string, ok: boolean, text: string) {
  results.push({ step, ok, note: text });
  out(`   ${ok ? green("PASS") : red("FAIL")} ${text}`);
  await pause(STEP_PAUSE_MS);
}
function block(title: string, body: string) {
  out(`   ┌─ ${title}`);
  for (const line of body.split("\n")) out(`   │ ${line}`);
  out("   └─");
}
const short = (sha: string) => sha.slice(0, 7);
/** No secret ever reaches the output: a key or a token is cut to its kind. */
const safe = (text: string) => text.replace(/\b(rtl|sk|ghs)_[A-Za-z0-9_-]{6,}/g, "$1_[redacted]");

// ---------------------------------------------------------------------------------------------
// The sandbox side: the bundle store, the provider and the image job, as the worker runs them.

const bundles = createLocalBundleStore(mkdtempSync(join(tmpdir(), "demo-bor-bundles-")));
const provider: SandboxProvider = useDocker
  ? createLocalDockerProvider({ deploymentId: DEPLOYMENT })
  : fakeProvider();

/** The fake provider answers `tar`, `docker build` and the agent's container. */
function fakeProvider(): SandboxProvider {
  const fake = createFakeProvider({ deploymentId: DEPLOYMENT });
  scriptAgent(fake);
  const agent = fake.onExec;
  const done = (stdout = ""): ExecResult => ({ exitCode: 0, stdout, stderr: "", timedOut: false });
  fake.onExec = async (vm, request) => {
    if (request.command.includes("tar -xzf")) return done();
    if (request.command.includes("rm -rf /home/user/source")) return done();
    if (request.command.includes("docker build")) return done("Successfully built (fake)\n");
    return agent(vm, request);
  };
  return fake;
}

const limits = createInMemoryUsageLimits();
const sourceQueue: string[] = [];

function sourceBuildDeps(): SourceBuildDeps {
  return {
    builds: createDrizzleBuildStore(db),
    ...sourceBuildReads(db),
    app: github,
    versions: createDrizzleVersionStore(db),
    bundles,
    limits,
    organizationIdOf: async () => ORGANIZATION_ID,
    recordCommit: async ({ versionId, ...commit }) => {
      await store.recordPushedCommit(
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
        db,
      );
    },
    buildImage: async (projectId, versionId) => {
      const build = (await createDrizzleBuildStore(db).recent(projectId, 5)).find(
        (one) => one.sandboxVersionId === versionId,
      );
      if (build) await printStages(build.id, "while the image builds");
      await runImageBuild(
        projectId,
        { versionId },
        {
          builds: createImageBuildStore(db),
          bundles,
          provider,
          deploymentId: DEPLOYMENT,
          secrets: createDrizzleSecretStore(db),
          vms: createDrizzleVmStore(db),
          limits,
          organizationIdOf: async () => ORGANIZATION_ID,
          callbackUrl: () => ORIGIN,
          sealingKey: () => ({ ok: true, key: SEALING }),
          enabled: async () => true,
          now: () => new Date(),
          every: () => () => {},
        },
      );
    },
    queue: async (_projectId, buildId) => {
      sourceQueue.push(buildId);
    },
    enabled: async () => true,
    onEnd: async (build) => {
      await resumeWaitingChecks(
        { projectId: build.projectId, repositoryId: REPOSITORY.id, sha: build.commitSha },
        db,
      );
    },
    now: () => new Date(),
  };
}

/** Each queued source build, as the worker's lane `repository_source_builds` runs it. */
async function runQueuedSourceBuilds() {
  const ids = sourceQueue.splice(0);
  for (const buildId of ids) await runSourceBuild(PROJECT_ID, { buildId }, sourceBuildDeps());
  return ids;
}

/** The three stages of the build page, as the page draws them. */
async function printStages(buildId: string, when: string) {
  const page = await getSandboxBuild(PROJECT_ID, buildId, USER, db);
  if (!page) return;
  const view = buildStages({ state: page.state, reason: page.reason, started: page.started });
  const mark = { done: "●", active: "◐", todo: "○", failed: "✕" } as const;
  fact(
    `build page, ${when}`,
    view.stages.map((stage) => `${mark[stage.state]} ${stage.label}`).join("  →  "),
  );
}

// ---------------------------------------------------------------------------------------------
// The setup's dependencies on the database: the real stores, Ana is an admin of the project.

function setupDeps(): RepositorySetupDeps {
  return {
    app: github,
    role: async (_projectId, userId) => (userId === USER ? "admin" : null),
    restricted: async () => false,
    link: (projectId, repositoryId) => setupLink(projectId, repositoryId, db),
    setupHeldElsewhere: (projectId, repositoryId) => setupHeldElsewhere(projectId, repositoryId, db),
    setCiKey: (projectId, repositoryId, keyId, expected) =>
      setCiKeyId(projectId, repositoryId, keyId, expected, db),
    setSetupPullRequest: (projectId, repositoryId, url, workflows) =>
      setSetupPullRequestUrl(projectId, repositoryId, url, workflows, db),
    keys: {
      refusal: async () => null,
      generate: () => generateApiKey("secret"),
      insert: async () => {
        throw new Error("Build on Ratel makes no CI key");
      },
      revoke: (projectId, keyId) => revokeProjectKey(projectId, keyId, db),
    },
    codeAgent: (projectId, codeAgentId) => setupCodeAgent(projectId, codeAgentId, db),
    codeAgents: (projectId, repositoryId) => setupCodeAgents(projectId, repositoryId, db),
    setSandboxPath: (projectId, codeAgentId, path) =>
      storeSandboxPath(projectId, codeAgentId, path, db),
    builderAvailable: () => false,
    queueSimulatedBuild: async () => {
      throw new Error("no simulated build in this demo");
    },
    setImageSource: (projectId, codeAgentId, source) =>
      storeImageSource(projectId, codeAgentId, source, db),
    startSourceBuild: async (projectId, codeAgentId) => {
      const commitSha = await github.branchHead(
        { installationId: INSTALLATION, fullName: REPOSITORY.fullName },
        "main",
      );
      const { build } = await startSourceBuild(
        { projectId, codeAgentId, commitSha, trigger: "setup" },
        sourceBuildDeps(),
      );
      return { buildId: build.id };
    },
    log: () => {},
  };
}

// ---------------------------------------------------------------------------------------------
// The webhook: a signed delivery through `receiveWebhook`, with the real handlers.

let deliveries = 0;
async function deliver(event: string, payload: unknown) {
  const body = JSON.stringify(payload);
  return receiveWebhook(
    {
      event,
      signature: `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex")}`,
      body,
      delivery: `demo-delivery-${++deliveries}`,
    },
    receiveDeps(),
  );
}

function receiveDeps(): ReceiveDeps {
  return {
    secret: WEBHOOK_SECRET,
    offForAll: () => false,
    linksForRepository: (id) => store.linksForRepository(id, db),
    enabled: async () => true,
    deliveries: {
      claim: (delivery, event) => store.claimDelivery(delivery, event, db),
      release: (delivery) => store.releaseDelivery(delivery, db),
    },
    recordCommit: (input) => store.recordCommit(input, db),
    sourceBuild: (link, event) =>
      sourceBuildOnChange(link, event, {
        agents: ratelBuildAgents(db),
        async compare(_link, base, head) {
          const repo = { installationId: INSTALLATION, fullName: REPOSITORY.fullName };
          return (await github.compareCommits(repo, base, head)).files;
        },
        start: (input) => startSourceBuild(input, sourceBuildDeps()),
      }),
    queueBeforeAfter: (input) => queueBeforeAfter(input, db),
  };
}

/** A pull request, from a branch of the repository itself or from a fork. */
async function openPullRequest(input: {
  number: number;
  title: string;
  branch: string;
  files: Record<string, string>;
  fork?: boolean;
}) {
  const base = repository.branches?.main as string;
  const head = shaOf(input.files, base);
  repository.commits[head] = input.files;
  repository.branches = { ...repository.branches, [input.branch]: head };
  const result = await deliver("pull_request", {
    action: "opened",
    number: input.number,
    pull_request: {
      title: input.title,
      user: { login: input.fork ? "mallory" : "ana" },
      draft: false,
      merged: false,
      head: {
        sha: head,
        ref: input.branch,
        repo: { id: input.fork ? 77_777 : REPOSITORY.id },
      },
      base: { sha: base, ref: "main", repo: { id: REPOSITORY.id } },
      updated_at: new Date().toISOString(),
    },
    repository: { id: REPOSITORY.id, full_name: REPOSITORY.fullName, default_branch: "main" },
    installation: { id: INSTALLATION },
    sender: { login: input.fork ? "mallory" : "ana", type: "User" },
  });
  return { base, head, result };
}

// ---------------------------------------------------------------------------------------------
// The before/after: the real check, its job, its drain and its PR comment.

async function versionSummary(versionId: string): Promise<SandboxVersionSummary | null> {
  const version = await createDrizzleVersionStore(db).get(PROJECT_ID, versionId);
  if (!version) return null;
  const { id, projectId, sandboxId, name, git, status, createdAt, config } = version;
  return {
    id,
    projectId,
    sandboxId,
    name,
    git,
    status,
    createdAt,
    tools: Object.keys(config.tools ?? {}).map((tool) => ({ name: tool, sideEffect: true })),
    params: [],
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
      listVersions: async () => [],
      getVersion: (_projectId, id) => versionSummary(id),
      // The trials run in the sandbox later; the demo scores them (see `scoreTrials`).
      startRun: async () => {
        throw new Error("the demo scores the trials itself");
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

const post = (checkId: string) =>
  postComment(checkId, {
    app: github,
    link: (projectId, repositoryId) => checkDeps().link(projectId, repositoryId),
    checks: checkStore(db),
    compare: compareRun(experiments()),
    links: { origin: ORIGIN },
  });

function checkDeps(): BeforeAfterDeps {
  return {
    enabled: async () => true,
    link: async (projectId, repositoryId) =>
      (await store.listRepositoryLinks(projectId, db)).find(
        (one) => one.repositoryId === repositoryId,
      ) ?? null,
    app: github,
    checks: checkStore(db),
    commits: commitFacts(db),
    versions: {
      get: async (_projectId, id) => {
        const version = await versionSummary(id);
        return version
          ? { id, status: version.status, tools: version.tools.map((tool) => tool.name) }
          : null;
      },
    },
    evals: { targets: (projectId) => evalTargets(projectId, experiments()) },
    classify: null,
    runs: runs(),
    post,
    sourceBuild: sourceBuildFacts(db),
    now: () => new Date(),
  };
}

function drainChecks() {
  return advanceChecks({
    checks: checkStore(db),
    runs: runs(),
    headVersion: async (check) => {
      const head = await commitFacts(db).find(check.projectId, check.repositoryId, check.headSha);
      return head?.sandboxVersionId
        ? await checkDeps().versions.get(check.projectId, head.sandboxVersionId)
        : null;
    },
    queue: (check) => queueBeforeAfter(check, db, { replace: false }),
    post,
    enabled: async () => true,
    now: () => new Date(),
  });
}

async function runBeforeAfterJobs() {
  const { rows } = await client.query<{ payload: unknown }>(
    "update jobs set status = 'done' where kind = $1 and status = 'queued' returning payload",
    [REPOSITORY_BEFORE_AFTER_JOB],
  );
  const ran = [];
  for (const job of rows) ran.push(await runBeforeAfter(PROJECT_ID, job.payload, checkDeps()));
  return ran;
}

/** The sandbox side of a running check: each trial of its runs ends, and every case passes. */
async function scoreTrials(checkId: string) {
  const check = await checkStore(db).get(checkId);
  if (!check) return;
  const experimentStore = createDrizzleExperimentStore(db);
  for (const run of check.runs) {
    for (const id of [run.before, run.after]) {
      if (!id) continue;
      await client.query(
        "update eval_trials set state = 'done', result = 'pass' where experiment_id = $1",
        [id],
      );
      await experimentStore.close(id, new Date());
    }
  }
}

const commentOf = (pullRequest: number) =>
  (github.comments.get(REPOSITORY.fullName) ?? []).find((c) => c.issueNumber === pullRequest)
    ?.body ?? "(no comment)";

// ---------------------------------------------------------------------------------------------
// The steps.

async function main() {
  out(bold("Ratel × GitHub: Build on Ratel, end to end"));
  note(
    `database: migrated PGlite · GitHub: FakeGitHubApp · build VMs: ${useDocker ? "local Docker provider" : "fake provider"}`,
  );
  ({ client, db } = await createEvalsDb());
  let codeAgentId = "";
  try {
    codeAgentId = await connect();
    await choice();
    const buildId = await wizard(codeAgentId);
    const versionId = await firstBuild(buildId);
    await run(versionId);
    await pullRequest();
    await forkPullRequest();
  } finally {
    await cleanUp();
  }
  out();
  out(bold("━━ Result ━━"));
  for (const { step, ok, note: text } of results) {
    out(`   ${ok ? green("PASS") : red("FAIL")} ${step.padEnd(26)} ${dim(text)}`);
  }
  await client.close();
  if (results.some((r) => !r.ok) || results.length < 6) process.exitCode = 1;
}

/** The repository is linked and its agent detected (as `repository_detect` records it). */
async function connect(): Promise<string> {
  await store.linkRepository(
    {
      projectId: PROJECT_ID,
      repositoryId: REPOSITORY.id,
      fullName: REPOSITORY.fullName,
      installationId: INSTALLATION,
      defaultBranch: "main",
      linkedBy: USER,
    },
    db,
  );
  await createDrizzleCodeAgentStore(db).save(
    { projectId: PROJECT_ID, repositoryId: REPOSITORY.id, sha: S0, now: new Date() },
    [
      {
        folder: FOLDER,
        language: "typescript",
        status: "detected",
        manual: {},
        fields: {
          name: "echo-agent",
          entryPoint: "handle.sh",
          framework: "ratel-serve",
          model: null,
          prompts: [],
          tools: [],
          dockerfilePath: `${FOLDER}/Dockerfile`,
          configPath: `${FOLDER}/ratel.yaml`,
        },
      },
    ],
  );
  const [agent] = await createDrizzleCodeAgentStore(db).rows(PROJECT_ID);
  note(`${REPOSITORY.fullName} is linked; Ratel found ${agent.name} in ${agent.folder}`);
  note(`with its Dockerfile (${agent.dockerfilePath}) and ratel.yaml`);
  // The evals the before/after runs on a pull request.
  const lookups = await seedEval(db, { name: "Order lookups" });
  for (const [name, message] of [
    ["where is A100", "Where is my order A100?"],
    ["where is A200", "Where is my order A200?"],
  ]) {
    await createDrizzleCaseStore(db).create({
      projectId: PROJECT_ID,
      evalId: lookups.id,
      name,
      labels: [],
      content: content({ input: { message } }),
      createdBy: USER,
    });
  }
  return agent.id;
}

async function choice() {
  section(1, "Sandboxes › New sandbox");
  const entry = sandboxCreateEntry({
    enabled: true,
    connected: true,
    installUrl: null,
    wizardHref: `/project/${PROJECT_ID}/sandbox-builds/new/repository`,
  });
  fact("button", NEW_SANDBOX_WORDS.button);
  fact("option 1", `${NEW_SANDBOX_WORDS.pushImage}: ${NEW_SANDBOX_WORDS.pushImageLine}`);
  fact("option 2", `${NEW_SANDBOX_WORDS.connectRepository} → ${entry?.href}`);
  const words = Object.values(NEW_SANDBOX_WORDS).join(" ");
  await verdict(
    "1. New sandbox choice",
    entry?.kind === "wizard" && !/GitHub first/i.test(words),
    "two equal options; GitHub is not required",
  );
}

async function wizard(codeAgentId: string): Promise<string> {
  section(2, "Wizard › Sandbox step: Build on Ratel");
  const agent = await setupCodeAgent(PROJECT_ID, codeAgentId, db);
  const proposed = proposedImageSource({
    imageSource: agent?.imageSource ?? null,
    dockerfilePath: agent?.dockerfilePath ?? null,
  });
  fact("options", "Build on Ratel · Build in your CI");
  fact("selected first", proposed === "ratel_build" ? "Build on Ratel" : "Build in your CI");
  const set = await setImageSource(
    { projectId: PROJECT_ID, codeAgentId, source: proposed, userId: USER },
    setupDeps(),
  );
  const secrets = [...(github.secrets.get(REPOSITORY.fullName)?.keys() ?? [])];
  const pulls = github.pullRequests.get(REPOSITORY.fullName) ?? [];
  fact("image source stored", set.ok ? set.source : set.reason);
  fact("repository secrets", secrets.length === 0 ? "none (no RATEL_API_KEY)" : secrets);
  fact("pull requests opened", pulls.length === 0 ? "none (no workflow)" : pulls.length);
  const buildId = set.ok ? (set.buildId ?? "") : "";
  const build = await createDrizzleBuildStore(db).get(buildId);
  fact("first build", `${build?.kind} build of ${short(build?.commitSha ?? "")} (main): ${build?.state}`);
  await printStages(buildId, "after the wizard");
  await verdict(
    "2. wizard: Build on Ratel",
    proposed === "ratel_build" &&
      set.ok &&
      secrets.length === 0 &&
      pulls.length === 0 &&
      build?.state === "queued",
    "default with a Dockerfile; no secret, no PR; the first build starts",
  );
  return buildId;
}

async function firstBuild(buildId: string): Promise<string> {
  section(3, "The build: docker build, snapshot, smoke check");
  note(
    useDocker
      ? "the job downloads the commit on Ratel's side, then builds in a local Docker VM (a minute or two)"
      : "the job downloads the commit on Ratel's side; the fake provider answers docker build",
  );
  const started = Date.now();
  await runQueuedSourceBuilds();
  const build = await createDrizzleBuildStore(db).get(buildId);
  await printStages(buildId, "at the end");
  const version = await createDrizzleVersionStore(db).get(
    PROJECT_ID,
    build?.sandboxVersionId ?? "",
  );
  fact("build", `${build?.state}${build?.reason ? ` (${build.reason})` : ""} in ${Math.round((Date.now() - started) / 1000)} s`);
  fact("version", `${version?.name} ${version?.id.slice(0, 8)} · ${version?.status} · source ${version?.source}`);
  fact("commit", `${short(version?.git?.commit ?? "")} (${version?.git?.dirty ? "dirty" : "clean"})`);
  fact("smoke check", version?.smoke?.ok ? `passed: ${JSON.stringify(version.smoke.output)}` : "-");
  const log = (build?.log ?? "").split("\n").filter((line) => line.startsWith(">"));
  block("build log (steps)", safe(log.join("\n")));
  const token = (await github.installationToken(INSTALLATION)).reveal().replace(/_\d+$/, "");
  fact("GitHub token in the log", (build?.log ?? "").includes(token) ? "YES" : "no");
  await verdict(
    "3. first build",
    build?.state === "ready" && version?.status === "ready" && version.source === "ratel_build",
    `ready version from the commit (${useDocker ? "real docker build" : "fake provider"})`,
  );
  return version?.id ?? "";
}

async function run(versionId: string) {
  section(4, "Playground: one run of the ready version");
  const runStore = createDrizzleRunStore(db);
  const pending: Array<Promise<void>> = [];
  const deps: RunDeps = {
    runs: runStore,
    vms: createDrizzleVmStore(db),
    versions: createDrizzleVersionStore(db),
    secrets: createDrizzleSecretStore(db),
    provider,
    limits,
    sealingKey: () => ({ ok: true, key: SEALING }),
    callbackUrl: () => ORIGIN,
    now: () => new Date(),
    background: (task) => {
      pending.push(task());
    },
  };
  const input = { message: "Where is my order A100?" };
  const started = await startRun(
    versionId,
    input,
    { projectId: PROJECT_ID, organizationId: ORGANIZATION_ID, requestedBy: USER },
    deps,
  );
  for (let task = pending.shift(); task; task = pending.shift()) await task;
  const ended = started.ok ? await runStore.get(PROJECT_ID, started.run.id) : null;
  fact("input", input);
  fact("status", ended?.status ?? (started.ok ? "?" : JSON.stringify(started)));
  fact("output", ended?.response?.output ?? "-");
  await verdict("4. Playground run", ended?.status === "completed", "the built image answers");
}

async function pullRequest() {
  section(5, "PR #2 changes the agent: Ratel builds the head, then the before/after");
  const base = repository.commits[repository.branches?.main as string];
  const opened = await openPullRequest({
    number: 2,
    title: "Say when the order arrives",
    branch: "feat/arrival",
    files: {
      ...base,
      [`${FOLDER}/answer.sh`]: answerSh("Your order A100 has shipped. It arrives on Friday."),
    },
  });
  const body = opened.result.body as Record<string, unknown> | null;
  fact("webhook", `${opened.result.status} · source builds ${JSON.stringify(body?.sourceBuilds)}`);
  await runBeforeAfterJobs();
  let check = await checkStore(db).newest(PROJECT_ID, REPOSITORY.id, 2);
  fact("check", `${check?.state}: ${check?.reason ?? ""}`);
  const waiting = commentOf(2);
  block("PR #2 comment, while Ratel builds", waiting);
  await pause();
  await runQueuedSourceBuilds();
  // The end of the build queued the check again (`onEnd`): the worker runs it.
  await runBeforeAfterJobs();
  check = await checkStore(db).newest(PROJECT_ID, REPOSITORY.id, 2);
  if (check?.state === "running") {
    await scoreTrials(check.id);
    await drainChecks();
    check = await checkStore(db).newest(PROJECT_ID, REPOSITORY.id, 2);
  }
  fact("check", `${check?.state}${check?.reason ? `: ${check.reason}` : ""}`);
  const result = commentOf(2);
  block("PR #2 comment, after the build", result);
  await pause();
  await verdict(
    "5. pull request",
    /Ratel builds the image/.test(waiting) && check?.state === "done" && result !== waiting,
    "the comment says Ratel builds the image, then gives the before/after",
  );
}

async function forkPullRequest() {
  section(6, "PR #3 from a fork: no build");
  const builds = (await createDrizzleBuildStore(db).recent(PROJECT_ID, 20)).length;
  const base = repository.commits[repository.branches?.main as string];
  const opened = await openPullRequest({
    number: 3,
    title: "Change the reply",
    branch: "patch-1",
    fork: true,
    files: { ...base, [`${FOLDER}/answer.sh`]: answerSh("pwned") },
  });
  const after = (await createDrizzleBuildStore(db).recent(PROJECT_ID, 20)).length;
  const body = opened.result.body as Record<string, unknown> | null;
  fact("webhook", `${opened.result.status} · source builds ${JSON.stringify(body?.sourceBuilds ?? [])}`);
  fact("builds", `${builds} before, ${after} after`);
  await verdict("6. fork pull request", after === builds, "a fork's code never builds on Ratel");
}

/** Deletes the VMs and snapshots that the demo left on the local Docker provider. */
async function cleanUp() {
  const vms = await provider.listVms({}).catch(() => []);
  for (const vm of vms) await provider.deleteVm(vm.vmRef).catch(() => undefined);
  const snapshots = await provider.listSnapshots().catch(() => []);
  for (const snapshot of snapshots) {
    await provider.deleteSnapshot(snapshot.snapshotRef).catch(() => undefined);
  }
}

await main();
