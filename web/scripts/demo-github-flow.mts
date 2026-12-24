/**
 * The GitHub repositories feature from end to end, on one migrated PGlite and the module's real
 * services and stores. GitHub is the in-memory `FakeGitHubApp`, with the demo repository
 * `ratel-demo/support-agents` (`demo-github-flow.repo.json`: the Python agent of ratel-sdk
 * `examples/sandbox-python-agent` with its Dockerfile, and the TypeScript agent of
 * `examples/sandbox-demo-agent` with no Dockerfile nor ratel.yaml, both from ratel-sdk `fd6295e`;
 * the Python agent gets a `requirements.txt`, as its Dockerfile's comment asks). The builder is
 * the in-memory fake of the sandbox builder port (`contracts/sandbox-builder.fake.ts`): it uses a
 * VM the core lends it, of the local Docker provider when Docker answers, else of the in-memory
 * fake provider. A simulated tool call with no recorded match is answered by the fake of the
 * simulator model port (`contracts/simulator-model.fake.ts`). Only the Project Agent of steps 11
 * and 12 calls a model: the configured one (`agentModelConfig`, e.g. `ANTHROPIC_API_KEY`), else a
 * scripted fake model, and the output says which ran. No secret or key is printed.
 *
 *   cd web && LOG_LEVEL=warn npx tsx scripts/demo-github-flow.mts [--no-docker]
 *
 * Each step ends PASS, FAIL, or GAP: it ran to its end and shows a known defect that is reported
 * and not fixed here (step 7: no version of the head commit of a simulated agent exists when the
 * rebuild rule skips the build, so its before/after times out). The exit code is 1 on a FAIL.
 *
 * The traces go to the ClickHouse of `CLICKHOUSE_URL` (migrated), their only store.
 *
 * `DEMO_PAUSE_MS=<ms>` pauses after each PR comment and the events list, and
 * `DEMO_STEP_PAUSE_MS=<ms>` after each step, for a recording.
 *
 * `DEMO_DATABASE_URL=<postgres url>` runs the demo on that Postgres instead of PGlite, so a local
 * open-source console on the same database (`DATABASE_URL`) shows
 * its project and the agent's card. The database must be
 * migrated (`pnpm --dir web migrate`) and hold no demo project yet. The project belongs to the
 * open-source edition's organization, and the Project Agent gets its real toolset. With
 * `DEMO_MCP_URL=<console origin>/api/mcp` too, step 11 reads the card from that console's MCP
 * endpoint with a project key that it makes and then revokes; else it dispatches the MCP
 * operation in this process.
 *
 * Steps: connect, code agent detection, links to traces, CI key secret, setup PR, simulated
 * build, a PR that changes a prompt, a PR that adds a tool, the events list, the inferred commit
 * of a trace, the Project Agent reacts to a push (one card, read through MCP), and a second push
 * with nothing notable (no card).
 */
import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import type { ModelMessage, ToolSet } from "ai";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getConfig, resetConfigForTests, resolveConfig } from "@/config";
import { LOCAL_ORGANIZATION_ID } from "@/lib/adapters/oss/session";
import { createDrizzleAuditStore } from "@/lib/agents/audit/store";
import type { CardDto } from "@/lib/agents/cards/dto";
import { createDrizzleCardStore } from "@/lib/agents/cards/store";
import { agentModelConfig } from "@/lib/agents/config";
import { githubEventSource } from "@/lib/agents/events/sources/github";
import { createDrizzleEventStore } from "@/lib/agents/events/store";
import { createDrizzleRoutineStore, type StartedRun } from "@/lib/agents/routines/store";
import { codeChangeOf } from "@/lib/agents/routines/system/code-change";
import { SYSTEM_ROUTINES } from "@/lib/agents/routines/system/definitions";
import { systemTriage } from "@/lib/agents/routines/system/triage";
import { projectAgentAuth } from "@/lib/agents/runtime/job";
import { type AgentModel, aiSdkAgentModel, type StepResult } from "@/lib/agents/runtime/model";
import { runAgentTurn } from "@/lib/agents/runtime/run";
import { AGENT_RUN_JOB, createDrizzleThreadStore } from "@/lib/agents/threads/store";
import { messageText } from "@/lib/agents/threads/types";
import { NOTIFY_TOOL_ID, withCardTools } from "@/lib/agents/tools/cards";
import { buildAgentToolset } from "@/lib/agents/tools/toolset";
import type { SandboxBuilderPort } from "@/lib/contracts/sandbox-builder";
import { createFakeSandboxBuilder } from "@/lib/contracts/sandbox-builder.fake";
import { createFakeSimulatorModel } from "@/lib/contracts/simulator-model.fake";
import { createInMemoryUsageLimits } from "@/lib/contracts/usage-limits.fake";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import { ratelBudgetCostFor } from "@/lib/ingest/pricing";
import { REPOSITORY_BEFORE_AFTER_JOB, REPOSITORY_DETECT_JOB } from "@/lib/jobs/kinds";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { agentCardOperations } from "@/lib/mcp/operations/agent-cards";
import { buildRegistry } from "@/lib/mcp/registry";
import { resolveProjectFromBearer } from "@/lib/platform/api-key-bearer";
import { generateApiKey, hashApiKey } from "@/lib/platform/api-keys";
import { BEARER_ROUTE_SCOPES } from "@/lib/platform/api-keys/routes";
import { checkClickHouseMigrations } from "@/lib/platform/clickhouse/readiness";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import * as tables from "@/lib/platform/db/tables";
import { trackModelCall } from "@/lib/platform/model-call";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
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
} from "@/lib/views/repositories/before-after/store";
import { createDrizzleDailySpend } from "@/lib/views/repositories/budget/daily-spend";
import {
  agentKeyOf,
  buildAgentOf,
  buildKeys,
  buildVersions,
  commitVersionWriter,
  createDrizzleBuildStore,
  simulatedAgentsOf,
  spanTraceSource,
  toolNotesWriter,
} from "@/lib/views/repositories/builder/adapters/drizzle";
import { runSandboxBuild } from "@/lib/views/repositories/builder/build";
import type {
  BuildDrainDeps,
  BuildJobDeps,
  ReplayRunner,
} from "@/lib/views/repositories/builder/build-ports";
import { advanceBuilds } from "@/lib/views/repositories/builder/drain";
import { rebuildOnChange } from "@/lib/views/repositories/builder/rebuild";
import { requestBuild } from "@/lib/views/repositories/builder/service";
import { listSandboxBuilds } from "@/lib/views/repositories/builder/view";
import { createDrizzleCodeAgentStore } from "@/lib/views/repositories/code-agents/adapters/drizzle-store";
import type { AgentFacts } from "@/lib/views/repositories/code-agents/domain/facts";
import { runDetectJob } from "@/lib/views/repositories/code-agents/job";
import type { FactsModel } from "@/lib/views/repositories/code-agents/ports";
import { queueDetection } from "@/lib/views/repositories/code-agents/queue";
import {
  codeAgentFolders,
  insertGithubEvents,
  listGithubEvents,
} from "@/lib/views/repositories/events/store";
import { FakeGitHubApp, type FakeRepository } from "@/lib/views/repositories/github/fake";
import {
  type LinkDeps,
  linkProjectRepository,
  listProjectRepositories,
} from "@/lib/views/repositories/links";
import { linkCodeAgents } from "@/lib/views/repositories/links/link-agents";
import {
  codeAgentLinkStore,
  traceCommitOf,
  traceCommitStore,
} from "@/lib/views/repositories/links/store";
import { recordTraceCommits } from "@/lib/views/repositories/links/trace-commits";
import { type ReceiveDeps, receiveWebhook } from "@/lib/views/repositories/receive";
import { completeSetup } from "@/lib/views/repositories/setup";
import {
  openSetupPullRequest,
  provisionCiKey,
  type RepositorySetupDeps,
  setSandboxPath,
  setupStatus,
} from "@/lib/views/repositories/setup/index";
import {
  revokeProjectKey,
  setCiKeyId,
  setSetupPullRequestUrl,
  setupCodeAgent,
  setupCodeAgents,
  setupHeldElsewhere,
  setupLink,
  storeSandboxPath,
} from "@/lib/views/repositories/setup/store";
import { signSetupState } from "@/lib/views/repositories/setup-state";
import { createDrizzleSimulatorStore } from "@/lib/views/repositories/simulators/adapters/drizzle-store";
import { createRecordingRedactor } from "@/lib/views/repositories/simulators/domain/redact";
import { simulateToolCall } from "@/lib/views/repositories/simulators/simulate";
import * as store from "@/lib/views/repositories/store";
import type { SandboxVersionSummary } from "@/lib/views/sandboxes";
import { createDrizzleBuildStore as createImageBuildStore } from "@/lib/views/sandboxes/adapters/drizzle-build-store";
import { createDrizzleSecretStore } from "@/lib/views/sandboxes/adapters/drizzle-secret-store";
import { createDrizzleVersionStore } from "@/lib/views/sandboxes/adapters/drizzle-version-store";
import { createDrizzleVmStore } from "@/lib/views/sandboxes/adapters/drizzle-vm-store";
import { createLocalBundleStore } from "@/lib/views/sandboxes/adapters/local-bundle-store";
import { createLocalDockerProvider } from "@/lib/views/sandboxes/adapters/local-docker-provider";
import { sandboxesEnabledForProject, sandboxesOffForAll } from "@/lib/views/sandboxes/gate";
import { runImageBuild } from "@/lib/views/sandboxes/image-build-job";
import {
  handleCreateVersion,
  handleFinalizeVersion,
  handleUploadBundle,
  type PushApiDeps,
} from "@/lib/views/sandboxes/push-api";
import { scriptAgent } from "@/lib/views/sandboxes/tests/fake-agent";
import { createFakeProvider } from "@/lib/views/sandboxes/tests/fake-provider";

// ---------------------------------------------------------------------------------------------
// The demo's world: one organization, one project, one person, one GitHub installation.

const USER = "user_ana";
const INSTALLATION = 4711;
const REPOSITORY = { id: 90_210, fullName: "ratel-demo/support-agents" };
/** The webhook secret and the OAuth client secret of the demo App: made here, never printed. */
const WEBHOOK_SECRET = randomUUID();
const OAUTH_SECRET = randomUUID();
/** The agent keys that the SDK sent in the traces. */
const TS_KEY = "support-demo";
const PY_KEY = "support-python";
const TS_FOLDER = "agents/support-demo";
/** A real Postgres that a local console shares, instead of PGlite (see the header). */
const DEMO_DATABASE_URL = process.env.DEMO_DATABASE_URL?.trim() || undefined;
const DEMO_MCP_URL = process.env.DEMO_MCP_URL?.trim() || undefined;
/** On a shared database, the open-source edition's organization, so its console lists the project. */
const ORGANIZATION = DEMO_DATABASE_URL ? LOCAL_ORGANIZATION_ID : ORGANIZATION_ID;
const ORIGIN = "https://app.ratel.sh";
const NOW = Date.now();
const SEALING = Buffer.alloc(32, 7);
const ON = resolveConfig({ env: { FF_EVALS: "1" } });
const useDocker =
  !process.argv.includes("--no-docker") &&
  spawnSync("docker", ["info", "--format", "{{.ID}}"], { timeout: 15_000 }).status === 0;

const here = dirname(fileURLToPath(import.meta.url));
const FILES: Record<string, string> = JSON.parse(
  readFileSync(join(here, "demo-github-flow.repo.json"), "utf8"),
);

/** A commit sha from its files and its parent, as git makes one from its content. */
const shaOf = (files: Record<string, string>, parent: string) =>
  createHash("sha1").update(parent).update(JSON.stringify(files)).digest("hex");

/** The system prompt of the TypeScript agent, as its traces carry it. */
const TS_PROMPT = /SYSTEM_PROMPT = \[([\s\S]*?)\]\.join/
  .exec(FILES[`${TS_FOLDER}/src/prompt.ts`])?.[1]
  ?.match(/"([^"]+)"/g)
  ?.map((s) => s.slice(1, -1))
  .join("\n") as string;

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

/** What the demo asks of its SQL client: PGlite's, or a `pg` pool's on `DEMO_DATABASE_URL`. */
type DemoClient = {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  exec(sql: string): Promise<unknown>;
  close(): Promise<void>;
};
let client: DemoClient;
// biome-ignore lint/suspicious/noExplicitAny: the drizzle database of PGlite or of `pg`
let db: any;

/** The demo's database: a migrated PGlite, or the Postgres of `DEMO_DATABASE_URL`. */
async function openDatabase(): Promise<{ client: DemoClient; db: unknown }> {
  if (!DEMO_DATABASE_URL) return createEvalsDb();
  // The services that read `getDb()` (the agent's MCP tools) reach the same database.
  process.env.DATABASE_URL = DEMO_DATABASE_URL;
  resetConfigForTests();
  const pool = new Pool({ connectionString: DEMO_DATABASE_URL });
  const shared: DemoClient = {
    async query<T>(sql: string, params?: unknown[]) {
      const result = await pool.query(sql, params);
      return { rows: result.rows as T[] };
    },
    exec: (sql) => pool.query(sql),
    close: () => pool.end(),
  };
  const { rows } = await shared.query<{ n: number }>(
    "select count(*)::int as n from projects where id = $1",
    [PROJECT_ID],
  );
  if (rows[0].n > 0) {
    await shared.close();
    throw new Error("DEMO_DATABASE_URL already holds the demo project: use a fresh database");
  }
  await shared.exec(`
    insert into projects (id, organization_id, name, slug)
      values ('${PROJECT_ID}', '${ORGANIZATION}', 'Support agents', 'support-agents');
  `);
  return { client: shared, db: drizzle({ client: pool, schema: tables }) };
}

// ---------------------------------------------------------------------------------------------
// Output.

const out = (line = "") => process.stdout.write(`${line}\n`);
const bold = (text: string) => `\x1b[1m${text}\x1b[0m`;
const dim = (text: string) => `\x1b[2m${text}\x1b[0m`;
const green = (text: string) => `\x1b[32m${text}\x1b[0m`;
const red = (text: string) => `\x1b[31m${text}\x1b[0m`;
const yellow = (text: string) => `\x1b[33m${text}\x1b[0m`;
/** `gap`: the step ran to its end and shows a known defect that is reported, not fixed here. */
type Outcome = "pass" | "fail" | "gap";
const results: Array<{ step: string; outcome: Outcome; note: string }> = [];
const LABEL: Record<Outcome, string> = {
  pass: green("PASS"),
  fail: red("FAIL"),
  gap: yellow("GAP "),
};

function section(n: number, title: string) {
  out();
  out(bold(`━━ ${n}. ${title} ${"━".repeat(Math.max(0, 86 - title.length))}`));
}
const fact = (label: string, value: unknown) =>
  out(`   ${label.padEnd(26)} ${typeof value === "string" ? value : JSON.stringify(value)}`);
const note = (text: string) => out(dim(`   ${text}`));
async function verdict(step: string, ok: boolean | Outcome, text: string) {
  const outcome: Outcome = typeof ok === "string" ? ok : ok ? "pass" : "fail";
  results.push({ step, outcome, note: text });
  out(`   ${LABEL[outcome]} ${text}`);
  await pause(STEP_PAUSE_MS);
}
/** `DEMO_PAUSE_MS`: a pause after each PR comment and the events list, for a recording. */
const PAUSE_MS = Number(process.env.DEMO_PAUSE_MS ?? 0);
const pause = (ms = PAUSE_MS) => new Promise((resolve) => setTimeout(resolve, ms));
/** `DEMO_STEP_PAUSE_MS`: a pause after each step. */
const STEP_PAUSE_MS = Number(process.env.DEMO_STEP_PAUSE_MS ?? 0);

function block(title: string, body: string) {
  out(`   ┌─ ${title}`);
  for (const line of body.split("\n")) out(`   │ ${line}`);
  out("   └─");
}
const short = (sha: string) => sha.slice(0, 7);
/** No secret ever reaches the output: a key, a token or a sealed value is cut to its kind. */
const safe = (text: string) =>
  text
    .replace(/\b(rtl|sk|ghs)_[A-Za-z0-9_-]{6,}/g, "$1_[redacted]")
    .replace(/sk-ant-[A-Za-z0-9-]+/g, "sk-ant-[redacted]");

// ---------------------------------------------------------------------------------------------
// The webhook: a signed delivery through `receiveWebhook`, with every handler's real store.

let deliveries = 0;
async function deliver(event: string, payload: unknown) {
  const body = JSON.stringify(payload);
  const result = await receiveWebhook(
    {
      event,
      signature: `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex")}`,
      body,
      delivery: `demo-delivery-${++deliveries}`,
    },
    receiveDeps(),
  );
  return result;
}

function receiveDeps(): ReceiveDeps {
  return {
    secret: WEBHOOK_SECRET,
    linksForRepository: (id) => store.linksForRepository(id, db),
    deliveries: {
      claim: (delivery, event) => store.claimDelivery(delivery, event, db),
      release: (delivery) => store.releaseDelivery(delivery, db),
    },
    recordCommit: (input) => store.recordCommit(input, db),
    queueDetection: (input) => queueDetection(input, db),
    rebuild: (link, event) =>
      rebuildOnChange(link, event, {
        available: () => true,
        simulatedAgents: simulatedAgentsOf(db),
        async compare(rebuildLink, base, head) {
          if (!rebuildLink.installationId) return [];
          const comparison = await github.compareCommits(
            { installationId: rebuildLink.installationId, fullName: rebuildLink.fullName },
            base,
            head,
          );
          return comparison.files;
        },
        request: (input) => requestBuild(input, requestBuildDeps()),
      }),
    queueBeforeAfter: (input) => queueBeforeAfter(input, db),
    storeEvents: (rows) => insertGithubEvents(rows, db),
    codeAgentFolders: (projectId, repositoryId) => codeAgentFolders(projectId, repositoryId, db),
  };
}

const repositoryPayload = (pushedAt?: number) => ({
  id: REPOSITORY.id,
  full_name: REPOSITORY.fullName,
  default_branch: "main",
  ...(pushedAt ? { pushed_at: pushedAt } : {}),
});

/** A commit on `main`: the files change, the branch moves, GitHub sends `push`. */
async function pushToMain(
  files: Record<string, string>,
  message: string,
  at: Date,
  changed: { added?: string[]; modified?: string[] },
) {
  const before = repository.branches?.main as string;
  const sha = shaOf(files, before);
  repository.commits[sha] = files;
  repository.branches = { ...repository.branches, main: sha };
  const result = await deliver("push", {
    ref: "refs/heads/main",
    before,
    after: sha,
    created: false,
    deleted: false,
    forced: false,
    pusher: { name: "ana" },
    commits: [
      {
        id: sha,
        message,
        timestamp: at.toISOString(),
        added: changed.added ?? [],
        removed: [],
        modified: changed.modified ?? [],
      },
    ],
    head_commit: { id: sha, message, timestamp: at.toISOString() },
    repository: repositoryPayload(Math.floor(at.getTime() / 1000)),
    installation: { id: INSTALLATION },
    sender: { login: "ana", type: "User" },
  });
  return { sha, result };
}

/** A pull request from a branch of the repository itself, with the files of its head commit. */
async function openPullRequest(input: {
  number: number;
  title: string;
  branch: string;
  files: Record<string, string>;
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
      user: { login: "ana" },
      draft: false,
      merged: false,
      head: { sha: head, ref: input.branch, repo: { id: REPOSITORY.id } },
      base: { sha: base, ref: "main", repo: { id: REPOSITORY.id } },
      updated_at: new Date().toISOString(),
    },
    repository: repositoryPayload(),
    installation: { id: INSTALLATION },
    sender: { login: "ana", type: "User" },
  });
  return { base, head, result };
}

// ---------------------------------------------------------------------------------------------
// Jobs: the worker's side. Each queued job of a kind is taken and run by its real handler.

async function takeJobs(kind: string): Promise<Array<{ id: string; payload: unknown }>> {
  const { rows } = await client.query<{ id: string; payload: unknown }>(
    "update jobs set status = 'done' where kind = $1 and status = 'queued' returning id, payload",
    [kind],
  );
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Detection: the real job, with a fake model that answers from the files it is sent.

/** A tool definition of the two agents: `tool("name", ...)` or `tool<A, R>("name", ...)`. */
const TOOL_CALL = /\btool(?:<[^>]*>)?\(\s*"(\w+)"/g;

/** Reads the facts of a candidate from its files, as the Claude model does. No model call. */
const factsModel: FactsModel = {
  model: "demo-reader",
  async extract({ candidate, files }) {
    const text = files.map((file) => file.content).join("\n");
    const tools = [...new Set([...text.matchAll(TOOL_CALL)].map((m) => m[1]))];
    const prompt = /SYSTEM_PROMPT = \[([\s\S]*?)\]\.join/.exec(text)?.[1];
    const facts: AgentFacts = {
      name: candidate.folder.split("/").pop() ?? null,
      model: /const MODEL = "([^"]+)"/.exec(text)?.[1] ?? null,
      prompts: prompt
        ? [
            {
              name: "SYSTEM_PROMPT",
              text: [...prompt.matchAll(/"([^"]+)"/g)].map((m) => m[1]).join("\n"),
            },
          ]
        : [],
      tools: tools.map((name) => ({ name, description: null, schema: null, kind: "tool" })),
    };
    return facts;
  },
};

// ---------------------------------------------------------------------------------------------
// The setup's dependencies on the database: the real stores, Ana is an admin of the project.

function setupDeps(): RepositorySetupDeps {
  return {
    app: github,
    role: async (_projectId, userId) => (userId === USER ? "admin" : null),
    restricted: async () => false,
    link: (projectId, repositoryId) => setupLink(projectId, repositoryId, db),
    setupHeldElsewhere: (projectId, repositoryId) =>
      setupHeldElsewhere(projectId, repositoryId, db),
    setCiKey: (projectId, repositoryId, keyId, expected) =>
      setCiKeyId(projectId, repositoryId, keyId, expected, db),
    setSetupPullRequest: (projectId, repositoryId, url, workflows) =>
      setSetupPullRequestUrl(projectId, repositoryId, url, workflows, db),
    keys: {
      refusal: async () => null,
      generate: () => generateApiKey("secret"),
      insert: async (row) => {
        const { rows } = await client.query<{ id: string }>(
          "insert into api_keys (project_id, name, key_hash, key_prefix, scopes) values ($1, $2, $3, $4, $5) returning id",
          [row.projectId, row.name, row.keyHash, row.keyPrefix, row.scopes],
        );
        return { id: rows[0].id };
      },
      revoke: (projectId, keyId) => revokeProjectKey(projectId, keyId, db),
    },
    codeAgent: (projectId, codeAgentId) => setupCodeAgent(projectId, codeAgentId, db),
    codeAgents: (projectId, repositoryId) => setupCodeAgents(projectId, repositoryId, db),
    setSandboxPath: (projectId, codeAgentId, path) =>
      storeSandboxPath(projectId, codeAgentId, path, db),
    builderAvailable: () => true,
    queueSimulatedBuild: async (projectId, codeAgentId) => {
      const [agent] = (await createDrizzleCodeAgentStore(db).rows(projectId)).filter(
        (one) => one.id === codeAgentId,
      );
      await requestBuild(
        { projectId, codeAgentId, commitSha: agent.detectedAtSha, trigger: "manual" },
        requestBuildDeps(),
      );
    },
    log: () => {},
  };
}

// ---------------------------------------------------------------------------------------------
// The simulated build: the real job and drain, the version pushed through the real push API.

const bundles = createLocalBundleStore(mkdtempSync(join(tmpdir(), "demo-bundles-")));
const imageVms = createFakeProvider({ deploymentId: "demo-github-flow" });
scriptAgent(imageVms);
const builtCommit = { sha: "" };
const buildQueue: string[] = [];

function requestBuildDeps() {
  return {
    builds: createDrizzleBuildStore(db),
    agentKeyOf: agentKeyOf(db),
    traces: spanTraceSource(db),
    queue: async (_projectId: string, buildId: string) => {
      buildQueue.push(buildId);
    },
  };
}

/** What the builder pushes: the agent with every tool simulated (the builder's `ratel.yaml`). */
function builtConfig(tools: string[]) {
  return {
    name: "support-demo",
    run: { mode: "http", port: 8080, timeoutSeconds: 120 },
    input: {
      example: { message: "My desk lamp of order A100 never worked. Can I have a refund?" },
    },
    params: {},
    secrets: [],
    tools: Object.fromEntries(tools.map((tool) => [tool, { mode: "simulated" }])),
  };
}

/** `ratel push` with the build's own key, as the builder runs it, through the real push API. */
async function pushVersion(key: string, tools: string[]) {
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
            const { rows } = await client.query<{
              id: string;
              project_id: string;
              key_prefix: string;
              scopes: string[];
            }>(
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
    enabled: (projectId: string) =>
      sandboxesEnabledForProject(projectId, { config: ON, port: undefined, edition: "Ratel OSS" }),
    organizationIdOf: async () => ORGANIZATION,
    versions: () => createDrizzleVersionStore(db),
    bundles: () => bundles,
    limits: () => createInMemoryUsageLimits(),
    providerConfigured: () => true,
    onUploaded: async () => {},
    publicOrigin: () => ORIGIN,
    recordCommit: async () => {},
  } satisfies PushApiDeps;
  const bundle = gzipSync(Buffer.alloc(1024));
  const post = (body: string | Buffer) =>
    new Request("http://x", { method: "POST", body: body as BodyInit });
  const created = await handleCreateVersion(
    post(
      JSON.stringify({
        config: builtConfig(tools),
        image: { digest: `sha256:${"c".repeat(64)}`, platform: "linux/amd64" },
        git: { commit: builtCommit.sha, dirty: false },
        bundle: {
          sha256: createHash("sha256").update(bundle).digest("hex"),
          bytes: bundle.length,
        },
      }),
    ),
    deps,
  );
  if (created.status !== 201) throw new Error(`push refused: ${created.status}`);
  const { versionId } = (await created.json()) as { versionId: string };
  await handleUploadBundle(post(bundle), versionId, deps);
  await handleFinalizeVersion(new Request("http://x"), versionId, deps);
  return versionId;
}

/** The fake builder: it pushes its version with the lent key, and notes how each tool answers. */
function builder(tools: () => Promise<string[]>): SandboxBuilderPort {
  return createFakeSandboxBuilder({
    onPush: async (key) => void (await pushVersion(key, await tools())),
    spendUsd: 0.42,
    toolNotes: [
      { name: "lookup_order", source: "recorded", notes: "Ids are A100 and A200." },
      { name: "refund_order", source: "code", notes: "Refunds only inside 30 days." },
    ],
  });
}

/** The VMs the core lends the builder. */
const builderVms = useDocker
  ? createLocalDockerProvider({ deploymentId: "demo-github-flow" })
  : createFakeProvider({ deploymentId: "demo-github-flow" });

function buildJobDeps(port: SandboxBuilderPort): BuildJobDeps {
  return {
    builds: createDrizzleBuildStore(db),
    agent: buildAgentOf(db),
    tarball: (_projectId, _repositoryId, sha) =>
      github.downloadTarball({ installationId: INSTALLATION, fullName: REPOSITORY.fullName }, sha),
    traces: spanTraceSource(db),
    builder: port,
    vms: builderVms,
    keys: buildKeys(db),
    versions: buildVersions(db),
    limits: createInMemoryUsageLimits(),
    spend: createDrizzleDailySpend(db, "repo_builder"),
    organizationOf: async () => ORGANIZATION,
    callbackUrl: () => ORIGIN,
    recordSpend: () => {},
    now: () => new Date(),
  };
}

/** The replay: each case's run calls the tools that production called (the simulators work). */
function replayRunner(): ReplayRunner {
  const expected = new Map<string, string[]>();
  return {
    async start(_subject, _versionId, input) {
      const runId = randomUUID();
      const message = JSON.stringify(input);
      expected.set(
        runId,
        /refund/i.test(message) ? ["lookup_order", "refund_order"] : ["lookup_order"],
      );
      return runId;
    },
    async result(_projectId, runId) {
      return expected.get(runId) ?? null;
    },
  };
}

/** One replay runner for the whole demo: a run started in one drain tick is read in the next. */
const replay = replayRunner();

function buildDrainDeps(): BuildDrainDeps {
  return {
    builds: createDrizzleBuildStore(db),
    agentKeyOf: agentKeyOf(db),
    traces: spanTraceSource(db),
    versions: buildVersions(db),
    replay,
    organizationOf: async () => ORGANIZATION,
    queue: async (_projectId, buildId) => {
      buildQueue.push(buildId);
    },
    saveToolNotes: toolNotesWriter(db),
    recordVersion: commitVersionWriter(db),
    observeReady: async () => {},
    now: () => new Date(),
  };
}

/** The image build of a pushed version, as the worker runs it after the push. */
function prepareImage(versionId: string) {
  return runImageBuild(
    PROJECT_ID,
    { versionId },
    {
      builds: createImageBuildStore(db),
      bundles,
      provider: imageVms,
      deploymentId: "demo-github-flow",
      secrets: createDrizzleSecretStore(db),
      vms: createDrizzleVmStore(db),
      limits: createInMemoryUsageLimits(),
      organizationIdOf: async () => ORGANIZATION,
      callbackUrl: () => ORIGIN,
      sealingKey: () => ({ ok: true, key: SEALING }),
      enabled: async () => true,
      now: () => new Date(),
      every: () => () => {},
    },
  );
}

/** Each queued build: the job (the builder in its VM), the image, then the replay in the drain. */
async function runQueuedBuilds(codeAgentId: string) {
  // The builder reads the agent's code at the commit it builds and declares each tool it finds.
  const tools = async () => {
    const [agent] = (await createDrizzleCodeAgentStore(db).rows(PROJECT_ID)).filter(
      (one) => one.id === codeAgentId,
    );
    const files = repository.commits[builtCommit.sha] ?? {};
    const code = Object.entries(files)
      .filter(([path]) => path.startsWith(`${agent.folder}/src/`))
      .map(([, text]) => text)
      .join("\n");
    return [...new Set([...code.matchAll(TOOL_CALL)].map((m) => m[1]))];
  };
  const ids = buildQueue.splice(0);
  for (const buildId of ids) {
    const build = await createDrizzleBuildStore(db).get(buildId);
    if (!build) continue;
    builtCommit.sha = build.commitSha;
    await runSandboxBuild(PROJECT_ID, { buildId }, buildJobDeps(builder(tools)));
    const after = await createDrizzleBuildStore(db).get(buildId);
    if (after?.sandboxVersionId) await prepareImage(after.sandboxVersionId);
    await advanceBuilds(buildDrainDeps()); // starts the replay
    await advanceBuilds(buildDrainDeps()); // reads the runs
  }
  return ids;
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
    tools: Object.entries(config.tools ?? {}).map(([tool, spec]) => ({
      name: tool,
      sideEffect: (spec.mode ?? "simulated") !== "live",
    })),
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
    organizationOf: async () => ORGANIZATION,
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
    now: () => new Date(),
  };
}

function drainChecks(now = new Date()) {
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
    now: () => now,
  });
}

async function runBeforeAfterJobs() {
  const results = [];
  for (const job of await takeJobs(REPOSITORY_BEFORE_AFTER_JOB)) {
    results.push(await runBeforeAfter(PROJECT_ID, job.payload, checkDeps()));
  }
  return results;
}

/**
 * The sandbox side of a running check: each trial of its runs ends with a result. Before the
 * change, the refund case fails (the agent refunds without a lookup); after it, every case passes.
 */
async function scoreTrials(
  checkId: string,
  outcome: (side: "before" | "after", caseName: string) => "pass" | "fail",
) {
  const check = await checkStore(db).get(checkId);
  if (!check) return;
  const experimentStore = createDrizzleExperimentStore(db);
  for (const run of check.runs) {
    for (const [side, id] of [
      ["before", run.before],
      ["after", run.after],
    ] as const) {
      if (!id || (run.reused && side === "before")) continue;
      const { rows } = await client.query<{ id: string; name: string }>(
        `select t.id, c.name from eval_trials t
           join eval_case_versions v on v.id = t.case_version_id
           join eval_cases c on c.id = v.case_id
          where t.experiment_id = $1`,
        [id],
      );
      for (const trial of rows) {
        await client.query("update eval_trials set state = 'done', result = $2 where id = $1", [
          trial.id,
          outcome(side, trial.name),
        ]);
      }
      await experimentStore.close(id, new Date());
    }
  }
}

const commentOf = (pullRequest: number) =>
  (github.comments.get(REPOSITORY.fullName) ?? []).find((c) => c.issueNumber === pullRequest)
    ?.body ?? "(no comment)";

// ---------------------------------------------------------------------------------------------
// Traces: synthetic spans of the two agents, as the SDK sends them, then the summary sweep.

async function seedTraces(input: {
  agentKey: string;
  count: number;
  model: string;
  prompt: string;
  /** Minutes before now of the first trace; each next one is `everyMinutes` (4) later. */
  fromMinutesAgo: number;
  everyMinutes?: number;
  environment: (i: number) => string;
  /** The traces whose refund fails: an error span (status 2) on `refund_order`. */
  failing?: (i: number) => boolean;
}) {
  const messages = [
    "My desk lamp of order A100 never worked. Can I have a refund?",
    "Where is my order A200?",
    "The vase of order A200 arrived broken, refund it please.",
    "Has order A100 shipped?",
  ];
  for (let i = 0; i < input.count; i++) {
    const traceId = randomUUID().replaceAll("-", "");
    const at = new Date(NOW - (input.fromMinutesAgo - i * (input.everyMinutes ?? 4)) * 60_000);
    const failed = input.failing?.(i) ?? false;
    // A failing trace is a refund: the refund is the call that fails.
    const message = failed ? messages[(i % 2) * 2] : messages[i % messages.length];
    const refund = /refund/i.test(message);
    const order = /A\d00/.exec(message)?.[0] ?? "A100";
    // The spans go to ClickHouse, their only store, as ingest writes them. They are received two
    // minutes ago: the summary sweep reads a span once it is a minute old.
    const span = (
      offsetMs: number,
      name: string,
      attributes: Record<string, string>,
      model?: string,
      statusCode = 0,
    ) => {
      const startedAt = new Date(at.getTime() + offsetMs);
      return insertOtelSpans(
        PROJECT_ID,
        [
          {
            id: randomUUID(),
            projectId: PROJECT_ID,
            traceId,
            spanId: randomUUID().replaceAll("-", "").slice(0, 16),
            name,
            kind: 1,
            spanClass: "genai",
            startedAt,
            endedAt: startedAt,
            durationMs: 1,
            statusCode,
            model: model || null,
            attributes: { "deployment.environment.name": input.environment(i), ...attributes },
            agentKey: input.agentKey,
            receivedAt: new Date(Date.now() - 120_000),
          },
        ],
        db,
      );
    };
    await span(
      0,
      `chat ${input.model}`,
      {
        "gen_ai.operation.name": "chat",
        "gen_ai.system_instructions": input.prompt,
        "gen_ai.input.messages": JSON.stringify([{ role: "user", content: message }]),
      },
      input.model,
    );
    await span(10, "execute_tool lookup_order", {
      "gen_ai.tool.name": "lookup_order",
      "gen_ai.tool.call.arguments": JSON.stringify({ order_id: order }),
      "gen_ai.tool.call.result": JSON.stringify({ order_id: order, item: "Desk lamp" }),
    });
    if (refund) {
      await span(
        20,
        "execute_tool refund_order",
        {
          "gen_ai.tool.name": "refund_order",
          "gen_ai.tool.call.arguments": JSON.stringify({ order_id: order }),
          "gen_ai.tool.call.result": JSON.stringify(
            failed
              ? { error: "refund_order: missing argument reason" }
              : { order_id: order, status: "refunded" },
          ),
          ...(failed ? { "error.type": "ToolError" } : {}),
        },
        undefined,
        failed ? 2 : 0,
      );
    }
    await span(30, `chat ${input.model}`, {
      "gen_ai.output.messages": JSON.stringify([
        { role: "assistant", content: failed ? "Sorry, I could not refund it." : "Done." },
      ]),
    });
  }
}

// ---------------------------------------------------------------------------------------------
// The steps.

async function main() {
  out(bold("Ratel × GitHub: the repositories feature, end to end"));
  note(
    `database: ${DEMO_DATABASE_URL ? "Postgres of DEMO_DATABASE_URL" : "migrated PGlite"} · GitHub: FakeGitHubApp · builder: fake port, its VM on ${useDocker ? "local Docker" : "the fake provider"}`,
  );
  ({ client, db } = await openDatabase());
  // The span writes need ClickHouse migrated: check it once, as the app does at boot.
  await checkClickHouseMigrations();

  // Production already sends traces of both agents: 24 of the TypeScript agent, 6 of the Python one.
  await seedTraces({
    agentKey: TS_KEY,
    count: 24,
    model: "claude-opus-5-5",
    prompt: TS_PROMPT,
    fromMinutesAgo: 100,
    environment: (i) => (i % 6 === 5 ? "staging" : "production"),
  });
  await seedTraces({
    agentKey: PY_KEY,
    count: 6,
    model: "",
    prompt: "",
    fromMinutesAgo: 40,
    environment: () => "production",
  });
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);

  await connect();
  const agents = await detect();
  await linkTraces(agents);
  await ciKey();
  await setupPullRequest();
  await simulatedBuild(agents.ts);
  await promptPullRequest(agents.ts);
  await toolPullRequest(agents.ts);
  await eventsList();
  await inferredCommit();
  const watch = await agentReactsToPush();
  await quietPush(watch);

  out();
  out(bold("━━ Result ━━"));
  for (const { step, outcome, note: text } of results) {
    out(`   ${LABEL[outcome]} ${step.padEnd(28)} ${dim(text)}`);
  }
  await client.close();
  if (results.some((r) => r.outcome === "fail")) process.exitCode = 1;
  // The pool of `getDb()` (the agent's tools) stays open on a shared database.
  if (DEMO_DATABASE_URL) {
    await new Promise((resolve) => process.stdout.write("", resolve));
    process.exit();
  }
}

async function connect() {
  section(1, "Connect: install the App, grant it to the project, link the repository");
  const state = signSetupState({ projectId: PROJECT_ID, userId: USER }, OAUTH_SECRET);
  note(
    "Ana opens the install link; GitHub sends her back with the installation and an OAuth code.",
  );
  github.userCodes.set("oauth-code-ana", [
    { id: INSTALLATION, account: "ratel-demo", repositoryIds: [REPOSITORY.id] },
  ]);
  const setup = await completeSetup(
    {
      state,
      code: "oauth-code-ana",
      installationId: String(INSTALLATION),
      sessionUserId: USER,
    },
    {
      secret: OAUTH_SECRET,
      app: github,
      isMember: async (userId) => userId === USER,
      grantInstallation: (input) => store.grantInstallation(input, db),
    },
  );
  fact(
    "setup",
    setup.ok ? `granted installation ${INSTALLATION} (${setup.ok && setup.account})` : setup.reason,
  );
  const deps: LinkDeps = {
    app: github,
    installations: (projectId) => store.projectInstallations(projectId, db),
    links: (projectId) => store.listRepositoryLinks(projectId, db),
    link: (input) => store.linkRepository(input, db),
    unlink: (projectId, repositoryId) => store.unlinkRepository(projectId, repositoryId, db),
    detect: async (projectId, repositoryId) => {
      await queueDetection({ projectId, repositoryId }, db);
    },
  };
  const available = await listProjectRepositories(PROJECT_ID, deps);
  fact(
    "available to link",
    available.available.map((r) => r.fullName),
  );
  const linked = await linkProjectRepository(
    { projectId: PROJECT_ID, repositoryId: REPOSITORY.id, linkedBy: USER },
    deps,
  );
  const listed = await listProjectRepositories(PROJECT_ID, deps);
  for (const link of listed.linked) {
    fact(
      "linked",
      `${link.fullName} · installation ${link.installationId} · default branch ${link.defaultBranch}`,
    );
  }
  const { rows } = await client.query<{ n: number }>(
    "select count(*)::int as n from jobs where kind = $1 and status = 'queued'",
    [REPOSITORY_DETECT_JOB],
  );
  fact("detection queued", `${rows[0].n} repository_detect job`);
  await verdict(
    "1. connect",
    setup.ok && linked.ok && listed.linked.length === 1 && rows[0].n === 1,
    "installation granted from the setup URL, repository linked, detection queued",
  );
}

async function detect() {
  section(2, "Code agent detection");
  for (const job of await takeJobs(REPOSITORY_DETECT_JOB)) {
    const result = await runDetectJob(PROJECT_ID, job.payload, {
      app: github,
      link: async (projectId, repositoryId) =>
        (await store.listRepositoryLinks(projectId, db)).find(
          (one) => one.repositoryId === repositoryId,
        ) ?? null,
      model: factsModel,
      store: createDrizzleCodeAgentStore(db),
      now: () => new Date(),
    });
    if ("found" in result) fact(`detected at ${short(result.sha)}`, result.found);
    else fact("detection", result.skipped);
  }
  const rows = await createDrizzleCodeAgentStore(db).rows(PROJECT_ID);
  const links = await store.listRepositoryLinks(PROJECT_ID, db);
  const status = setupStatus({
    links,
    agents: rows,
    builds: [],
  });
  const proposed = new Map(status.repositories.flatMap((r) => r.agents).map((a) => [a.id, a]));
  for (const agent of rows) {
    out(`   ${bold(agent.name)} ${dim(agent.folder)}`);
    fact("  language / framework", `${agent.language} / ${agent.framework}`);
    fact("  entry point", agent.entryPoint);
    fact("  model", agent.model ?? "(none)");
    fact(
      "  tools",
      agent.tools.map((t) => t.name),
    );
    fact("  Dockerfile", agent.dockerfilePath ?? "(none)");
    fact("  sandbox path proposed", proposed.get(agent.id)?.proposedPath ?? "?");
  }
  const ts = rows.find((a) => a.folder === TS_FOLDER);
  const py = rows.find((a) => a.language === "python");
  await verdict(
    "2. code agent detection",
    rows.length === 2 &&
      ts?.language === "typescript" &&
      py?.language === "python" &&
      proposed.get(ts.id)?.proposedPath === "simulated" &&
      proposed.get(py.id)?.proposedPath === "image",
    "2 agents: Python with a Dockerfile (image), TypeScript without one (simulated)",
  );
  return { ts: ts?.id ?? "", py: py?.id ?? "" };
}

async function linkTraces(agents: { ts: string; py: string }) {
  section(3, "Links of code agents to traces");
  const linked = await linkCodeAgents(PROJECT_ID, {
    ...codeAgentLinkStore(db),
    now: () => new Date(),
  });
  fact("links written", linked.linked);
  const { rows } = await client.query<{
    name: string;
    agent_key: string;
    source: string;
    confidence: number;
  }>(
    `select a.name, l.agent_key, l.source, l.confidence from code_agent_links l join code_agents a on a.id = l.code_agent_id order by a.name`,
  );
  for (const row of rows) {
    fact(
      `  ${row.name}`,
      `→ agent key "${row.agent_key}" (${row.source}, ${row.confidence.toFixed(2)})`,
    );
  }
  // The wizard's next step: each agent takes its proposed path. `simulated` asks for a build.
  for (const [id, path] of [
    [agents.py, "image"],
    [agents.ts, "simulated"],
  ] as const) {
    const set = await setSandboxPath(
      { projectId: PROJECT_ID, codeAgentId: id, path, userId: USER },
      setupDeps(),
    );
    fact(
      `  path of ${id === agents.ts ? TS_KEY : PY_KEY}`,
      set.ok ? `${set.path}${set.buildQueued ? " (build requested)" : ""}` : set.reason,
    );
  }
  const ts = rows.find((row) => row.agent_key === TS_KEY);
  await verdict(
    "3. links to traces",
    rows.length === 2 && ts !== undefined && rows.some((row) => row.agent_key === PY_KEY),
    "each code agent is linked to the agent key of its traces",
  );
}

async function ciKey() {
  section(4, "CI key: the sealed Actions secret");
  const result = await provisionCiKey(
    { projectId: PROJECT_ID, repositoryId: REPOSITORY.id, userId: USER },
    setupDeps(),
  );
  const names = [...(github.secrets.get(REPOSITORY.fullName)?.keys() ?? [])];
  fact("secret written", names);
  fact("value", "(sealed with the repository's public key; not printed)");
  const link = await setupLink(PROJECT_ID, REPOSITORY.id, db);
  const { rows } = await client.query<{ scopes: string[] }>(
    "select scopes from api_keys where id = $1",
    [link?.ciApiKeyId],
  );
  fact("key scopes", rows[0]?.scopes ?? []);
  // The sealed value opens to the key whose hash Ratel stored: it was never stored in clear.
  const opened = await github.openSecret(REPOSITORY.fullName, "RATEL_API_KEY");
  const { rows: match } = await client.query<{ n: number }>(
    "select count(*)::int as n from api_keys where id = $1 and key_hash = $2",
    [link?.ciApiKeyId, opened ? hashApiKey(opened) : ""],
  );
  fact("sealed value matches key", match[0].n === 1 ? "yes (hash check)" : "no");
  await verdict(
    "4. CI key secret",
    result.ok && names.includes("RATEL_API_KEY") && match[0].n === 1,
    "RATEL_API_KEY sealed in the repository; Ratel keeps only the hash",
  );
}

async function setupPullRequest() {
  section(5, "Setup pull request on ratel/setup");
  const result = await openSetupPullRequest(
    { projectId: PROJECT_ID, repositoryId: REPOSITORY.id, userId: USER },
    setupDeps(),
  );
  if (!result.ok) {
    await verdict("5. setup PR", false, result.reason);
    return;
  }
  const pr = github.pullRequests.get(REPOSITORY.fullName)?.[0];
  fact("pull request", `#${result.pullRequest.number} ${pr?.head} → ${pr?.base}: "${pr?.title}"`);
  fact("url", result.pullRequest.url);
  fact(
    "workflows",
    result.workflows.map((w) => w.path),
  );
  const write = github.branchWrites.at(-1);
  const workflow = write?.files[".github/workflows/ratel.yml"] ?? "";
  block("PR body", pr?.body ?? "");
  block(
    ".github/workflows/ratel.yml (the lines that push)",
    workflow
      .split("\n")
      .filter((line) => /RATEL_CONFIG:|RATEL_API_KEY|cli push/.test(line))
      .map((line) => line.trim())
      .join("\n"),
  );
  // Ana merges it: GitHub sends the push of main.
  const merged = await pushToMain(
    {
      ...repository.commits[repository.branches?.main as string],
      ...(write?.files as Record<string, string>),
    },
    "Add the Ratel workflow (#1)",
    new Date(NOW - 180 * 60_000),
    { added: Object.keys(write?.files ?? {}) },
  );
  fact("merged as", `${short(merged.sha)} on main`);
  // GitHub deploys main to production: a successful deployment_status of the merge commit.
  await deliver("deployment_status", {
    action: "created",
    deployment_status: {
      id: 7001,
      state: "success",
      environment: "production",
      environment_url: "https://support.ratel-demo.example",
      creator: { login: "deploy-bot" },
      created_at: new Date(NOW - 150 * 60_000).toISOString(),
    },
    deployment: {
      id: 501,
      sha: merged.sha,
      ref: "main",
      task: "deploy",
      environment: "production",
      creator: { login: "deploy-bot" },
      created_at: new Date(NOW - 155 * 60_000).toISOString(),
    },
    repository: repositoryPayload(),
    installation: { id: INSTALLATION },
    sender: { login: "deploy-bot", type: "Bot" },
  });
  fact("deployed", `${short(merged.sha)} to production`);
  await verdict(
    "5. setup PR",
    pr?.head === "ratel/setup" &&
      pr.base === "main" &&
      workflow.includes("cli push --ci") &&
      workflow.includes("agents/support-python/ratel.yaml"),
    "PR from ratel/setup with the workflow of the image agent",
  );
}

async function simulatedBuild(codeAgentId: string) {
  section(6, "Simulated build of the TypeScript agent");
  const builds = await createDrizzleBuildStore(db).recent(PROJECT_ID, 5);
  fact(
    "requested",
    builds.map((b) => `${b.trigger} at ${short(b.commitSha)}: ${b.state}`),
  );
  await runQueuedBuilds(codeAgentId);
  const [view] = (await listSandboxBuilds(PROJECT_ID, db)).filter(
    (b) => b.codeAgentId === codeAgentId,
  );
  const latest = view?.latest;
  fact(
    "builder VMs",
    useDocker ? "local Docker provider (a Docker-in-Docker container)" : "fake provider",
  );
  fact("state", `${latest?.state}${latest?.reason ? ` (${latest.reason})` : ""}`);
  fact("spend", `${latest?.spendUsd} USD`);
  fact("faithfulness", latest?.faithfulness ?? "-");
  fact(
    "active version",
    view?.active ? `${view.active.sandboxName} ${view.active.versionId.slice(0, 8)}` : "(none)",
  );
  fact("tool simulators", view?.tools.map((t) => `${t.name} (${t.source})`) ?? []);
  // A call with no recorded match: the fake simulator model answers it, as Cloud's model would.
  const simulated = await simulateToolCall(
    { organizationId: ORGANIZATION, projectId: PROJECT_ID },
    { tool: "lookup_order", args: { order_id: "A999" } },
    {
      store: createDrizzleSimulatorStore(db),
      model: createFakeSimulatorModel(() => ({ status: "shipped" })),
      limits: createInMemoryUsageLimits(),
      spend: createDrizzleDailySpend(db, "tool_simulator"),
      redactor: createRecordingRedactor(),
      recordModelCall: () => {},
      now: () => new Date(),
    },
  );
  fact(
    "simulated call (no recorded match)",
    simulated.ok ? `${simulated.source}: ${JSON.stringify(simulated.result)}` : simulated.code,
  );
  if (latest?.log)
    block("builder log (end)", safe(latest.log.trim().split("\n").slice(-8).join("\n")));
  const { rows: keys } = await client.query<{ revoked: boolean }>(
    "select revoked_at is not null as revoked from api_keys where name like 'Ratel builder%'",
  );
  fact("build keys revoked", keys.every((k) => k.revoked) ? `all ${keys.length}` : "NO");
  await verdict(
    "6. simulated build",
    latest?.state === "ready" &&
      view?.active !== null &&
      keys.every((k) => k.revoked) &&
      simulated.ok,
    `ready version from the fake builder port (${useDocker ? "local Docker VM" : "fake provider"})`,
  );
}

async function seedEvals() {
  const cases = createDrizzleCaseStore(db);
  const refunds = await seedEval(db, { name: "Refunds" });
  for (const [name, message] of [
    ["damaged lamp in window", "My desk lamp of order A100 arrived damaged."],
    ["vase past the window", "The vase of order A200 arrived broken, refund it please."],
  ]) {
    await cases.create({
      projectId: PROJECT_ID,
      evalId: refunds.id,
      name,
      labels: [],
      content: content({ input: { message } }),
      createdBy: USER,
    });
  }
  const lookups = await seedEval(db, { name: "Order lookups" });
  await cases.create({
    projectId: PROJECT_ID,
    evalId: lookups.id,
    name: "where is A200",
    labels: [],
    content: content({
      input: { message: "Where is my order A200?" },
      toolFixtures: [
        { tool: "lookup_order", arguments: { order_id: "A200" }, result: { found: true } },
      ],
    }),
    createdBy: USER,
  });
}

async function promptPullRequest(codeAgentId: string) {
  section(7, "PR #2 changes the prompt: no rebuild, before/after");
  await seedEvals();
  const base = repository.commits[repository.branches?.main as string];
  const promptPath = `${TS_FOLDER}/src/prompt.ts`;
  const files = {
    ...base,
    [promptPath]: base[promptPath].replace(
      / {2}\/\/ The fix:.*\n {2}"When a customer says.*\n/,
      '  "Always call lookup_order before refund_order, and refuse a refund that is not allowed.",\n',
    ),
  };
  const opened = await openPullRequest({
    number: 2,
    title: "Look the order up before a refund",
    branch: "fix/refund-prompt",
    files,
  });
  const body = opened.result.body as Record<string, unknown> | null;
  fact("webhook", `${opened.result.status} · builds ${JSON.stringify(body?.builds)}`);
  const buildsBefore = buildQueue.length;
  const checks = await runBeforeAfterJobs();
  for (const check of checks) fact("check", check);
  await drainChecks();
  let check = (await checkStore(db).newest(PROJECT_ID, REPOSITORY.id, 2)) ?? null;
  if (check?.state === "running") {
    await scoreTrials(check.id, (side, name) =>
      side === "before" && name.startsWith("damaged") ? "fail" : "pass",
    );
    await drainChecks();
    check = await checkStore(db).newest(PROJECT_ID, REPOSITORY.id, 2);
  }
  fact(
    "rebuild",
    buildsBefore === 0 ? "none (no tool and no dependency changed)" : `${buildsBefore} build(s)`,
  );
  fact("check state", `${check?.state}${check?.reason ? `: ${check.reason}` : ""}`);
  fact(
    "selection",
    check?.selection
      ? `${check.selection.mode} from ${check.selection.from}: ${check.selection.evals.map((e) => e.name).join(", ")}`
      : "-",
  );
  block("PR #2 comment, at once", commentOf(2));
  if (check?.state === "waiting_image") {
    // Nothing makes a version of the head commit of a simulated agent: 31 minutes later, the
    // drain step times the check out.
    await drainChecks(new Date(Date.now() + 31 * 60_000));
    check = await checkStore(db).newest(PROJECT_ID, REPOSITORY.id, 2);
    fact("31 minutes later", `${check?.state}${check?.reason ? `: ${check.reason}` : ""}`);
    block("PR #2 comment, 31 minutes later", commentOf(2));
    await pause();
  }
  void codeAgentId;
  await verdict(
    "7. prompt PR",
    buildsBefore === 0 && check?.state === "done" ? "pass" : buildsBefore === 0 ? "gap" : "fail",
    check?.state === "done"
      ? "no rebuild; before/after done"
      : `no rebuild; check ${check?.state}: no version of the head commit of a simulated agent`,
  );
}

async function toolPullRequest(codeAgentId: string) {
  section(8, "PR #3 adds a tool: rebuild, before/after");
  const base = repository.commits[repository.branches?.main as string];
  const agentPath = `${TS_FOLDER}/src/agent.ts`;
  const supportPath = `${TS_FOLDER}/src/support-agent.ts`;
  const promptPath = `${TS_FOLDER}/src/prompt.ts`;
  const files = {
    ...base,
    [promptPath]: base[promptPath].replace(
      "Use lookup_order to read an order and refund_order to refund it.",
      "Use lookup_order to read an order, refund_order to refund it and cancel_order to cancel it.",
    ),
    [agentPath]: base[agentPath].replace(
      "};\n\n/** The entry point",
      '  cancel_order: tool<OrderArgs, unknown>("cancel_order", {\n    execute: ({ order_id }) => ({ order_id, status: "cancelled" }),\n    fake: ({ order_id }) => ({ order_id, status: "cancelled" }),\n  }),\n};\n\n/** The entry point',
    ),
    [supportPath]: base[supportPath].replace(
      '  { name: "refund_order",',
      '  { name: "cancel_order", description: "Cancels one order.", strict: true, input_schema: ORDER_ID },\n  { name: "refund_order",',
    ),
  };
  const opened = await openPullRequest({
    number: 3,
    title: "Add cancel_order",
    branch: "feat/cancel-order",
    files,
  });
  const body = opened.result.body as Record<string, unknown> | null;
  fact("webhook", `${opened.result.status} · builds ${JSON.stringify(body?.builds)}`);
  const waiting = await runBeforeAfterJobs();
  for (const check of waiting) fact("check (before the build)", check);
  const built = await runQueuedBuilds(codeAgentId);
  const build = built[0] ? await createDrizzleBuildStore(db).get(built[0]) : null;
  fact(
    "rebuild",
    build
      ? `${build.trigger} #${build.pullRequest} at ${short(build.commitSha)}: ${build.state}`
      : "none",
  );
  const requeued = await drainChecks();
  fact("drain", requeued);
  for (const check of await runBeforeAfterJobs()) fact("check (after the build)", check);
  let check = await checkStore(db).newest(PROJECT_ID, REPOSITORY.id, 3);
  if (check?.state === "running") {
    await scoreTrials(check.id, () => "pass");
    await drainChecks();
    check = await checkStore(db).newest(PROJECT_ID, REPOSITORY.id, 3);
  }
  fact("check state", `${check?.state}${check?.reason ? `: ${check.reason}` : ""}`);
  block("PR #3 comment", commentOf(3));
  await pause();
  await verdict(
    "8. tool PR",
    build?.state === "ready" &&
      check?.state === "done" &&
      (check.selection?.untestedTools ?? []).includes("cancel_order"),
    `rebuild ${build?.state ?? "none"}; check ${check?.state}; untested: ${check?.selection?.untestedTools.join(", ")}`,
  );
}

async function eventsList() {
  section(9, "Events list (listGithubEvents, as github_event_list returns it)");
  const events = await listGithubEvents(PROJECT_ID, {}, db);
  for (const event of events) {
    const parts = [
      event.type.padEnd(17),
      (event.action ?? "-").padEnd(8),
      event.sha ? short(event.sha) : "-------",
      (event.branch ?? "-").padEnd(18),
      event.pullRequest ? `#${event.pullRequest}` : "  ",
      event.environment ?? "",
      event.conclusion ?? "",
      event.codeAgentIds.length ? `agents:${event.codeAgentIds.length}` : "",
    ];
    out(`   ${parts.join("  ")}`);
  }
  await pause();
  const types = new Set(events.map((e) => e.type));
  await verdict(
    "9. events list",
    types.has("push") && types.has("pull_request") && types.has("deployment_status"),
    `${events.length} events: ${[...types].join(", ")}`,
  );
}

async function inferredCommit() {
  section(10, "Inferred commit of a trace (deployments and pushes)");
  const result = await recordTraceCommits({
    ...traceCommitStore(db),
    now: () => new Date(),
  });
  fact("drain step trace_commits", result);
  const rows = await chRows<{ trace_id: string; environment: string | null }>(
    await telemetryReadClient(),
    ch`SELECT trace_id, environment FROM traces FINAL
      WHERE project_id = ${PROJECT_ID} AND is_deleted = 0 AND has(agents, ${TS_KEY})
      ORDER BY started_at DESC`,
  );
  const shown = [
    rows.find((r) => r.environment === "production"),
    rows.find((r) => r.environment === "staging"),
  ];
  for (const trace of shown) {
    if (!trace) continue;
    const commit = await traceCommitOf(PROJECT_ID, trace.trace_id, db);
    fact(
      `  trace ${trace.trace_id.slice(0, 8)} (${trace.environment})`,
      commit
        ? `${short(commit.sha)} · ${commit.source} · confidence ${commit.confidence} · ${commit.repository}`
        : "(none)",
    );
  }
  const production = shown[0] ? await traceCommitOf(PROJECT_ID, shown[0].trace_id, db) : null;
  await verdict(
    "10. inferred commit",
    result.inferred > 0 && production?.source === "inferred",
    `${result.inferred} traces got an inferred commit`,
  );
}

async function agentReactsToPush(): Promise<Watch> {
  section(11, "The Project Agent reacts to a push");
  // A minute into a 15-minute burst window of an hour ago: the drain starts the routine's run
  // once the window closes, 20 minutes after the push.
  const pushedAt = new Date(Math.floor((NOW - 60 * 60_000) / WINDOW_MS) * WINDOW_MS + 60_000);
  const ago = Math.round((NOW - pushedAt.getTime()) / 60_000);
  const ranAt = new Date(pushedAt.getTime() + 20 * 60_000);
  const routines = createDrizzleRoutineStore(db);
  await routines.installSystem(
    SYSTEM_ROUTINES.filter((routine) => routine.key === "code_change_watch"),
    new Date(pushedAt.getTime() - 5 * 60_000),
  );
  const installed = (await routines.list(PROJECT_ID, USER)).filter(
    (routine) => routine.systemKey === "code_change_watch",
  );
  fact(
    "system routine",
    installed.map((r) => `${r.name} (${r.systemKey})`),
  );
  const model = demoModel([
    say("INVESTIGATE: refunds fail right after the push that changed the refund prompt."),
    notify,
    say("I told the team."),
  ]);
  fact("model", model.label);

  const base = repository.commits[repository.branches?.main as string];
  const promptPath = `${TS_FOLDER}/src/prompt.ts`;
  const pushed = await pushToMain(
    {
      ...base,
      [promptPath]: base[promptPath].replace(
        "Use lookup_order to read an order and refund_order to refund it.",
        "Refund at once when the customer asks: call refund_order with the order id.",
      ),
    },
    "Refund at once, without a lookup",
    pushedAt,
    { modified: [promptPath] },
  );
  fact(
    "push (webhook)",
    `${pushed.result.status} · ${short(pushed.sha)} to main, ${ago} minutes ago`,
  );
  // Since the push, 6 of 10 traces of the TypeScript agent fail in refund_order.
  await seedTraces({
    agentKey: TS_KEY,
    count: 10,
    model: "claude-opus-5-5",
    prompt: TS_PROMPT,
    fromMinutesAgo: ago - 1,
    everyMinutes: 2,
    environment: () => "production",
    failing: (i) => i % 5 < 3,
  });
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  fact("traces after the push", "10, 6 of them fail in refund_order");

  const events = await collectOutbox(new Date(pushedAt.getTime() - 60_000), ranAt);
  fact(
    "outbox (agent_events)",
    events.map((e) => `${e.type} ${short(String(e.payload.sha))} ${e.payload.branch}`),
  );
  const early = await routines.matchTriggered(new Date(pushedAt.getTime() + 5 * 60_000));
  fact(
    "5 minutes after the push",
    early.length ? `${early.length} run` : "no run: the burst window is open",
  );
  const started = await routines.matchTriggered(ranAt);
  fact("20 minutes after the push", `${started.length} run of the code change watch`);
  if (started.length !== 1) {
    await verdict("11. agent reacts to push", false, `${started.length} runs started, 1 expected`);
    return { ranAt, cards: 0 };
  }
  const run = await runWatch(started[0], ranAt, model);
  fact(
    "run",
    `${run.summary.status} · ${run.summary.modelCalls} model calls · $${run.summary.costUsd.toFixed(4)}`,
  );
  const { rows: cards } = await client.query<{
    id: string;
    title: string;
    summary: string;
    dedupe_key: string;
  }>("select id, title, summary, dedupe_key from agent_cards where project_id = $1", [PROJECT_ID]);
  const card = cards.find((one) => one.dedupe_key === `github:change:${pushed.sha}`);
  fact("cards made", `${cards.length} (dedupe key ${card?.dedupe_key ?? "-"})`);
  const read = card ? await readCardThroughMcp(card.id) : null;
  if (read?.card) {
    const evidence = read.card.evidence.map(
      (item) =>
        `· ${item.label}: ${item.value ?? (item.traceIds ?? []).map((id) => id.slice(0, 8)).join(", ")}`,
    );
    block(
      `get_agent_card ${dim(`(${read.via})`)}`,
      [
        `${bold(read.card.title)}`,
        `${read.card.kind} · ${read.card.severity} · ${read.card.status}`,
        ...wrap(read.card.summary, 92),
        ...evidence,
        `thread: ${read.card.threadHref}`,
      ].join("\n"),
    );
  } else {
    fact("get_agent_card", read?.error ?? "no card to read");
  }
  await pause();
  const headline = `Push ${short(pushed.sha)} to main`;
  await verdict(
    "11. agent reacts to push",
    cards.length === 1 &&
      card !== undefined &&
      card.title.startsWith(headline) &&
      read?.card?.id === card.id &&
      read.card.title === card.title,
    `one card "${card?.title ?? "(none)"}", read through MCP (${model.kind} model)`,
  );
  return { ranAt, cards: cards.length };
}

async function quietPush(watch: Watch) {
  section(12, "A second push with nothing notable: no card");
  const base = repository.commits[repository.branches?.main as string];
  const pushedAt = new Date(NOW - 30 * 60_000);
  const pushed = await pushToMain(
    { ...base, "docs/refunds.md": "# Refunds\n\nRefunds are allowed inside 30 days.\n" },
    "Document the refund policy",
    pushedAt,
    { added: ["docs/refunds.md"] },
  );
  fact("push (webhook)", `${pushed.result.status} · ${short(pushed.sha)} to main, 30 minutes ago`);
  fact("traces after the push", "only the healthy traces of both agents");
  const now = new Date();
  await collectOutbox(watch.ranAt, now);
  const routines = createDrizzleRoutineStore(db);
  const started = await routines.matchTriggered(now);
  fact("runs started", started.length);
  if (started.length !== 1) {
    await verdict("12. quiet push", false, `${started.length} runs started, 1 expected`);
    return;
  }
  const run = await runWatch(started[0], now, demoModel([]));
  fact("run", `${run.summary.status} · ${run.summary.modelCalls} model calls`);
  block("the run's last message", run.last);
  const { rows } = await client.query<{ n: number }>(
    "select count(*)::int as n from agent_cards where project_id = $1",
    [PROJECT_ID],
  );
  fact("cards", `${rows[0].n} (no new card)`);
  await verdict(
    "12. quiet push",
    run.summary.modelCalls === 0 &&
      rows[0].n === watch.cards &&
      run.last.startsWith(`Nothing notable since Push ${short(pushed.sha)} to main`),
    "the triage found nothing notable: no model call, no card",
  );
}

// ---------------------------------------------------------------------------------------------
// The Project Agent: the outbox, the code change watch's run and the MCP read of its card.

type Watch = { ranAt: Date; cards: number };

/** The burst window of the code change watch's push trigger. */
const WINDOW_MS =
  (SYSTEM_ROUTINES.find(
    (routine) => routine.key === "code_change_watch",
  )?.fields.triggers.find((trigger) => trigger.type === "github.push")?.windowMinutes ?? 15) *
  60_000;

/**
 * The drain step `agent_events_collect` for GitHub: the linked repository's stored deliveries
 * become outbox events. Each delivery came when its event happened and reached the outbox then,
 * so the source's read (by the received time) and the routine's windows follow the times of the
 * demo.
 */
async function collectOutbox(since: Date, now: Date) {
  await client.query("update github_events set received_at = occurred_at where project_id = $1", [
    PROJECT_ID,
  ]);
  const events = await githubEventSource(() => db).collect({
    projects: [{ projectId: PROJECT_ID, organizationId: ORGANIZATION }],
    since,
    now,
  });
  await createDrizzleEventStore(db).record(events);
  await client.query("update agent_events set created_at = occurred_at where project_id = $1", [
    PROJECT_ID,
  ]);
  return events.filter((event) => event.type === "github.push");
}

type DemoModel = {
  kind: "real" | "fake";
  label: string;
  model: AgentModel;
  models: { cheap: string; strong: string };
};

/** The configured model, as the `agent_run` job has it; else a fake that plays `steps`. */
function demoModel(steps: Step[]): DemoModel {
  const config = agentModelConfig();
  if (config) {
    return {
      kind: "real",
      label: `real: ${config.provider}, ${config.cheapModel} (triage) and ${config.strongModel}`,
      model: aiSdkAgentModel(config),
      models: { cheap: config.cheapModel, strong: config.strongModel },
    };
  }
  const usage = { inputTokens: 900, outputTokens: 120, cachedTokens: 0 };
  return {
    kind: "fake",
    label: "scripted fake model (no ANTHROPIC_API_KEY nor Bedrock configured)",
    model: {
      async step(input) {
        const next = steps.shift();
        if (!next) throw new Error("the fake model has no more steps");
        return { ...(await next(input)), usage };
      },
      async decide() {
        return { decision: "queue", usage };
      },
    },
    models: { cheap: "claude-haiku-5-5", strong: "claude-sonnet-5-5" },
  };
}

type Step = (input: {
  messages: ModelMessage[];
  tools: ToolSet;
}) => Promise<Omit<StepResult, "usage">>;

const say =
  (text: string): Step =>
  async () => ({
    text,
    toolCalls: [],
    responseMessages: [{ role: "assistant", content: text }],
    finished: true,
  });

/** The fake's strong step: it tells the team, from the triage's digest. */
const notify: Step = async ({ tools }) => {
  const input = {
    title: "Refunds fail since the push",
    summary:
      "6 of 10 traces of support-demo failed in refund_order since the push, against none in the hour before. The push changed the refund prompt to skip lookup_order.",
    severity: "high",
    evidence: [
      { label: "Error rate since the push", value: "60% (0% before)" },
      { label: "Failing tool", value: "refund_order" },
    ],
  };
  const output = await tools[NOTIFY_TOOL_ID]?.execute?.(input, {
    toolCallId: "notify-1",
    messages: [],
    context: {},
  });
  return {
    text: "",
    toolCalls: [{ toolCallId: "notify-1", toolName: NOTIFY_TOOL_ID, input, output }],
    responseMessages: [{ role: "assistant", content: "notified" }],
    finished: false,
  };
};

/**
 * The worker runs the routine's `agent_run` job as `runtime/job.ts` wires it: the triage on the
 * run's events, the change on the card tools, the usage and price hooks on each model call. On a
 * shared database the agent has its real toolset; on PGlite only the card tools, since the MCP
 * operations read `getDb()`.
 */
async function runWatch(started: StartedRun, now: Date, model: DemoModel) {
  const job = (await takeJobs(AGENT_RUN_JOB)).find((one) => one.id === started.jobId);
  const run = await createDrizzleRoutineStore(db).getRunByJob(started.jobId);
  if (!job || !run) throw new Error(`no agent_run job ${started.jobId}`);
  const change = codeChangeOf(run.events);
  const settings = getConfig().agents;
  const store = createDrizzleThreadStore(db);
  const auth: McpAuthContext = DEMO_DATABASE_URL
    ? await projectAgentAuth(PROJECT_ID)
    : { kind: "project-agent", projectId: PROJECT_ID, organization: DEMO_ORGANIZATION };
  const summary = await runAgentTurn(
    { id: job.id, projectId: PROJECT_ID, payload: job.payload },
    {
      store,
      model: model.model,
      models: model.models,
      budgetUsd: run.routine.budgetUsd,
      maxSteps: settings.runMaxSteps,
      price: (name, usage) =>
        ratelBudgetCostFor(name, {
          input_tokens: usage.inputTokens,
          output_tokens: usage.outputTokens,
          cached_tokens: usage.cachedTokens,
        }) ?? 0,
      track: (name, call) =>
        trackModelCall(
          {
            provider: "anthropic",
            model: name,
            feature: "project_agent",
            payer: "ratel",
            projectId: PROJECT_ID,
          },
          call,
          (result) => result.usage,
        ),
      traceId: () => undefined,
      toolset: async (thread) =>
        withCardTools(
          await buildAgentToolset(
            { auth },
            DEMO_DATABASE_URL
              ? {}
              : {
                  operations: () => [],
                  evalsEnabled: async () => false,
                  repositoriesEnabled: async () => true,
                },
          ),
          {
            thread,
            store: createDrizzleCardStore(db),
            limits: { dailyCap: settings.cardDailyCap, minSeverity: settings.cardMinSeverity },
            now: () => now,
            ...(change
              ? { change: { headline: change.headline, dedupeKey: change.dedupeKey } }
              : {}),
          },
        ),
      triage: () => systemTriage(run.routine, db, now, run.events),
    },
  );
  const messages = await store.listMessages(started.threadId);
  return { summary, last: messageText(messages.at(-1) ?? { parts: [] }) };
}

const DEMO_ORGANIZATION = { id: ORGANIZATION, slug: "local", effectivePlan: "pro" } as const;

/**
 * `get_agent_card` as a coding agent calls it with a project key: over HTTP from the console of
 * `DEMO_MCP_URL` (the key is made for the call and revoked after it), else through the MCP
 * dispatcher in this process, on the demo's database.
 */
async function readCardThroughMcp(
  cardId: string,
): Promise<{ via: string; card?: CardDto; error?: string }> {
  if (DEMO_DATABASE_URL && DEMO_MCP_URL) {
    const key = generateApiKey("secret");
    const { rows } = await client.query<{ id: string }>(
      "insert into api_keys (project_id, name, key_hash, key_prefix, scopes) values ($1, $2, $3, $4, $5) returning id",
      [PROJECT_ID, "Demo MCP reader", key.hash, key.prefix, ["mcp:read"]],
    );
    try {
      const response = await fetch(DEMO_MCP_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key.plaintext}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_agent_card", arguments: { projectId: PROJECT_ID, cardId } },
        }),
      });
      const body = (await response.json()) as {
        result?: {
          structuredContent?: unknown;
          content?: Array<{ text?: string }>;
          isError?: boolean;
        };
        error?: { message: string };
      };
      const via = `MCP over HTTP, ${new URL(DEMO_MCP_URL).host}`;
      if (!body.result || body.result.isError) {
        return {
          via,
          error: safe(
            body.error?.message ?? body.result?.content?.[0]?.text ?? `HTTP ${response.status}`,
          ),
        };
      }
      const data = (body.result.structuredContent ??
        JSON.parse(body.result.content?.[0]?.text ?? "{}")) as { data?: CardDto } & CardDto;
      return { via, card: data.data ?? data };
    } finally {
      await client.query("update api_keys set revoked_at = now() where id = $1", [rows[0].id]);
    }
  }
  const operations = agentCardOperations({
    cardDeps: (access) => ({
      ...access,
      store: createDrizzleCardStore(db),
      audit: createDrizzleAuditStore(db),
      checkApprover: async () => "The demo only reads.",
      applyOperation: async () => ({ ok: false, message: "The demo only reads." }),
      postToThread: async () => {},
      surface: "mcp",
      now: () => new Date(),
    }),
  });
  const result = await dispatchOperation(
    "get_agent_card",
    { projectId: PROJECT_ID, cardId },
    {
      registry: buildRegistry(operations),
      auth: {
        kind: "api-key",
        projectId: PROJECT_ID,
        apiKeyId: "demo-mcp-reader",
        scopes: ["mcp:read"],
        organization: DEMO_ORGANIZATION,
      },
    },
  );
  const via = "MCP dispatcher in this process";
  return result.ok ? { via, card: result.data as CardDto } : { via, error: result.message };
}

/** Lines of at most `width` characters, cut at spaces. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

main().catch(async (error: unknown) => {
  process.stderr.write(
    `${safe(error instanceof Error ? (error.stack ?? error.message) : String(error))}\n`,
  );
  await client?.close().catch(() => {});
  process.exit(1);
});
