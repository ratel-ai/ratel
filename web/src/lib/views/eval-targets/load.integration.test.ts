import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import {
  type EvalsServerOperationDeps,
  evalsServerOperations,
} from "@/lib/mcp/operations/evals-servers";
import { buildRegistry } from "@/lib/mcp/registry";
import {
  addServer,
  addVersion,
  ORGANIZATION_ID,
  OTHER_PROJECT_ID,
  PROJECT_ID,
  SERVER_KEY,
  SHA,
  setup,
} from "../mcp-evals/tests/support";
import { sandboxBuilds } from "../repositories/builder/schema";
import { codeAgents } from "../repositories/code-agents/schema";
import { codeAgentLinks } from "../repositories/links/schema";
import { sandboxVersions } from "../sandboxes/schema";
import { loadEvalTargets } from "./load";
import type { EvalTarget } from "./targets";

test("the list has the agents and the servers of the linked repositories of the project only", async () => {
  const { db, serverId } = await setup();
  const [agent] = await db.insert(codeAgents).values(agentRow()).returning();
  await db.insert(codeAgentLinks).values({
    codeAgentId: agent.id,
    projectId: PROJECT_ID,
    agentKey: "support_agent",
    source: "manual",
    confidence: 1,
  });
  await db
    .insert(codeAgents)
    .values([
      agentRow({ agentKey: "gone", status: "missing" }),
      agentRow({ agentKey: "unlinked", repositoryId: 99 }),
      agentRow({ agentKey: "other", projectId: OTHER_PROJECT_ID }),
    ]);
  await addServer(db, { repositoryId: 99, dockerfilePath: null });
  await addServer(db, { status: "missing", dockerfilePath: null });

  // Only a ready build with a ready version makes an agent ready, and the newest one names it.
  const ready = async (name: string, over: Partial<typeof codeAgents.$inferInsert> = {}) => {
    const [row] = await db
      .insert(codeAgents)
      .values(agentRow({ agentKey: name, ...over }))
      .returning();
    return row;
  };
  const built = await ready("built");
  const failed = await ready("failed");
  await addBuild(db, built, "older", 1);
  await addBuild(db, built, "newest", 2);
  await addBuild(db, built, "retired", 3, { status: "retired" });
  await addBuild(db, failed, "broken", 1, { state: "failed" });

  const registry = buildRegistry(
    evalsServerOperations({
      enabled: async () => true,
      targets: (projectId) => loadEvalTargets(projectId, db, async () => false),
    } as Partial<EvalsServerOperationDeps> as EvalsServerOperationDeps),
  );
  const listed = await dispatchOperation("evals_target_list", { projectId: PROJECT_ID }, {
    registry,
    auth: {
      kind: "api-key",
      projectId: PROJECT_ID,
      apiKeyId: "k",
      scopes: ["*"],
      organization: { id: ORGANIZATION_ID, slug: "acme", effectivePlan: "pro" },
    },
    resolveProject: async () => ({ id: PROJECT_ID, organizationId: ORGANIZATION_ID }),
  } as never);
  assert.ok(listed.ok, JSON.stringify(listed));
  const { targets, repositories } = listed.data as {
    targets: EvalTarget[];
    repositories: unknown[];
  };
  assert.deepEqual(
    targets.map(({ kind, id, name, codeName, state }) => [kind, id, name, codeName, state]),
    [
      ["agent", built.id, "built", "Support", "ready"],
      ["agent", failed.id, "failed", "Support", "needs_setup"],
      ["mcp_server", serverId, SERVER_KEY, "orders", "needs_setup"],
      ["agent", agent.id, "support_agent", "Support", "needs_setup"],
    ],
  );
  assert.equal(targets[0]?.sandbox, "newest");
  assert.deepEqual(repositories, [
    { repositoryId: 4242, repository: "acme/orders", agents: 3, servers: 1, reading: "unknown" },
  ]);
});

async function addBuild(
  // biome-ignore lint/suspicious/noExplicitAny: the drizzle database of `setup`
  db: any,
  agent: typeof codeAgents.$inferSelect,
  sandbox: string,
  minute: number,
  { state = "ready", status = "ready" } = {},
) {
  const versionId = await addVersion(db, sandbox);
  await db
    .update(sandboxVersions)
    .set({ status, config: { name: sandbox, input: { example: {} } } })
    .where(eq(sandboxVersions.id, versionId));
  await db.insert(sandboxBuilds).values({
    projectId: agent.projectId,
    codeAgentId: agent.id,
    commitSha: `${minute}`.repeat(40),
    trigger: "manual",
    state,
    sandboxVersionId: versionId,
    createdAt: new Date(2026, 11, 1, 0, minute),
  });
}

function agentRow(over: Partial<typeof codeAgents.$inferInsert> = {}) {
  return {
    projectId: PROJECT_ID,
    repositoryId: 4242,
    folder: "agents/support",
    language: "typescript",
    name: "Support",
    entryPoint: "agents/support/agent.ts",
    framework: "ai-sdk",
    detectedAtSha: SHA,
    status: "detected",
    ...over,
  };
}
