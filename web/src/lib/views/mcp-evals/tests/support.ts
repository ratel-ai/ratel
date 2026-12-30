import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDrizzleDatasetStore } from "../../evals/adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "../../evals/adapters/drizzle-eval-store";
import type { EvalScorer } from "../../evals/domain/eval";
import { buildPredefined } from "../../evals/domain/predefined-scorers";
import { codeMcpServerLinks, codeMcpServers } from "../../repositories/code-mcp-servers/schema";
import { projectRepositories } from "../../repositories/schema";
import type { SandboxRun } from "../../sandboxes";
import { createDrizzleSecretStore } from "../../sandboxes/adapters/drizzle-secret-store";
import { createDrizzleVersionStore } from "../../sandboxes/adapters/drizzle-version-store";
import { serverSandboxName } from "../../sandboxes/domain/server-image";
import type { RunProgram } from "../../sandboxes/runs";
import { sandboxVersions } from "../../sandboxes/schema";
import { createSandboxDb, PROJECT_ID } from "../../sandboxes/tests/support";
import type { McpEvalDeps, ProfileActor } from "../service";
import { createMcpEvalStore } from "../store";
import { turnsOfProject } from "../trace-cases";
import { hasTraceRows, traceConsent } from "../trace-consent";

export { ORGANIZATION_ID, OTHER_PROJECT_ID, PROJECT_ID } from "../../sandboxes/tests/support";

export const KEY = Buffer.alloc(32, 9);
export const NOW = new Date("2026-12-23T12:00:00Z");
export const SHA = "a".repeat(40);
export const SERVER_KEY = "orders-mcp";
/** A member of the organization who is no admin. */
export const PERSON: ProfileActor = { id: "ana", person: true, admin: false };
const REPOSITORY_ID = 4242;

export type Started = {
  versionId: string;
  input: unknown;
  program: RunProgram;
  requestedBy: string;
};

/** A project with a linked repository and one MCP server, and the service over a real database. */
export async function setup(over: Partial<McpEvalDeps> = {}) {
  const { db } = await createSandboxDb();
  await db.insert(projectRepositories).values(repositoryRow());
  const serverId = await addServer(db);
  const started: Started[] = [];
  const deps: McpEvalDeps = {
    store: createMcpEvalStore(db),
    versions: createDrizzleVersionStore(db, "mcp_servers"),
    secrets: createDrizzleSecretStore(db),
    sealingKey: () => ({ ok: true, key: KEY }),
    productionHosts: async () => new Set(["api.prod.example", "db.prod.example"]),
    dns: {
      addresses: async (host) => (host === "api.prod.example" ? ["93.184.215.99"] : []),
      aliases: async (host) => (host === "alias.example.com" ? ["api.prod.example"] : []),
    },
    providerProblem: () => null,
    traceCases: {
      serverTraces: async () => [],
      turnsOfTraces: async () => new Map(),
      loadTurn: async () => null,
    },
    turnsOfProject: (projectId, turnIds) => turnsOfProject(projectId, turnIds, db),
    traceConsent: (projectId) => traceConsent(projectId, db),
    hasTraceRows: (projectId, versionIds) => hasTraceRows(projectId, versionIds, db),
    agent: {
      problem: async () => null,
      run: async () => ({ ok: true, response: { output: "done" } }),
    },
    startRun: async (versionId, input, { program, requestedBy }) => {
      started.push({ versionId, input, program, requestedBy });
      return { ok: true, run: { id: randomUUID() } as SandboxRun };
    },
    getRun: async () => null,
    queueBuild: async () => undefined,
    evals: createDrizzleEvalStore(db),
    datasets: createDrizzleDatasetStore(db),
    now: () => NOW,
    ...over,
  };
  return { db, deps, serverId, started };
}

// biome-ignore lint/suspicious/noExplicitAny: the drizzle database of `createSandboxDb`
export async function addServer(db: any, over: Record<string, unknown> = {}): Promise<string> {
  const [row] = await db
    .insert(codeMcpServers)
    .values({
      projectId: PROJECT_ID,
      repositoryId: REPOSITORY_ID,
      folder: "",
      language: "typescript",
      entryPoint: `server-${randomUUID()}.ts`,
      name: "orders",
      framework: "official",
      transports: ["http"],
      tools: ["get_order"],
      dockerfilePath: "Dockerfile",
      status: "detected",
      detectedAtSha: SHA,
      ...over,
    })
    .returning({ id: codeMcpServers.id });
  if (over.link !== false && over.projectId === undefined && over.dockerfilePath === undefined) {
    await db.insert(codeMcpServerLinks).values({
      serverId: row.id,
      projectId: PROJECT_ID,
      serverKey: SERVER_KEY,
      source: "manual",
      confidence: 1,
    });
  }
  return row.id;
}

/** A ready version of the image of a server. */
// biome-ignore lint/suspicious/noExplicitAny: the drizzle database of `createSandboxDb`
export async function addVersion(db: any, serverId: string): Promise<string> {
  const made = await createDrizzleVersionStore(db, "mcp_servers").create(
    {
      projectId: PROJECT_ID,
      apiKeyId: null,
      config: {
        name: serverSandboxName(serverId),
        input: { example: {} },
        image: { dockerfile: "Dockerfile", context: "." },
      },
      image: null,
      git: { commit: SHA, dirty: false },
      bundle: { sha256: "0".repeat(64), bytes: 1 },
      source: "ratel_build",
    },
    async () => ({ ok: true }),
  );
  if (!made.ok) throw new Error(made.message);
  await db
    .update(sandboxVersions)
    .set({ status: "ready", imageRef: "snapshot" })
    .where(eq(sandboxVersions.id, made.version.id));
  return made.version.id;
}

function repositoryRow(): typeof projectRepositories.$inferInsert {
  return {
    projectId: PROJECT_ID,
    repositoryId: REPOSITORY_ID,
    installationId: 1,
    fullName: "acme/orders",
    defaultBranch: "main",
    linkedBy: "ana",
  };
}

/** The scorer "Output field equals a value" of the library. */
export function fieldEquals(field: string, value: string): EvalScorer {
  const settings = { field, value };
  const built = buildPredefined("output_field_equals", settings);
  if (!built.ok) throw new Error(built.message);
  return {
    id: field,
    name: field,
    gating: true,
    definition: built.definition,
    ref: { source: "predefined", key: "output_field_equals", settings },
  };
}
