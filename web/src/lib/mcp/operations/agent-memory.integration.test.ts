// The registry first: the operation modules import each other through it.
import "@/lib/mcp/operations";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createDrizzleAuditStore } from "@/lib/agents/audit/store";
import type { MemoryItemDto } from "@/lib/agents/memory/dto";
import { createDrizzleMemoryStore } from "@/lib/agents/memory/store";
import { agentAuditEntries } from "@/lib/agents/schema";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { McpOperationError } from "@/lib/mcp/errors";
import type { OperationContext } from "@/lib/mcp/registry";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { getLogger } from "@/lib/platform/logger";
import { agentMemoryOperations } from "./agent-memory";

/** A coding agent reads and changes the agents' memory through MCP (spec 7, 9.5). */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";

let client: PGlite;
let db: ReturnType<typeof getDb>;

const auth: McpAuthContext = {
  kind: "oauth",
  externalUserId: "user_ana",
  userId: "u-1",
  memberships: [
    {
      organizationId: ORG,
      role: "member",
      organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
    },
  ],
};
const ctx: OperationContext = {
  auth,
  projectId: PROJECT,
  organizationId: ORG,
  logger: getLogger("test"),
};

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
  `);
  db = drizzle(client) as unknown as ReturnType<typeof getDb>;
});

after(async () => {
  await client.close();
});

function operations(enabled = true) {
  const list = agentMemoryOperations({
    enabled: async () => enabled,
    memoryDeps: (access) => ({
      ...access,
      store: createDrizzleMemoryStore(db),
      audit: createDrizzleAuditStore(db),
      surface: "mcp",
      now: () => new Date("2026-11-30T10:00:00Z"),
    }),
  });
  return new Map(list.map((operation) => [operation.id, operation]));
}

async function run(id: string, params: Record<string, unknown>, enabled = true) {
  const operation = operations(enabled).get(id);
  assert.ok(operation, id);
  return operation.execute(ctx, operation.params.parse({ projectId: PROJECT, ...params }));
}

test("save, list with a query, change and delete an item through MCP, audited with the surface mcp", async () => {
  const saved = (await run("save_agent_memory", { content: "Refunds are scored by hand." }))
    .data as MemoryItemDto;
  assert.deepEqual(
    { scope: saved.scope, source: saved.source, author: saved.authorId },
    { scope: "project", source: "user", author: "user_ana" },
  );

  const listed = (await run("list_agent_memory", { query: "refund scorer" })).data as {
    count: number;
    items: MemoryItemDto[];
    summary: string;
  };
  assert.equal(listed.count, 1);
  assert.equal(listed.items[0]?.id, saved.id);

  const changed = (
    await run("change_agent_memory", { itemId: saved.id, content: "Refunds are scored weekly." })
  ).data as MemoryItemDto;
  assert.equal(changed.content, "Refunds are scored weekly.");

  await run("delete_agent_memory", { itemId: saved.id });
  const after = (await run("list_agent_memory", {})).data as { count: number };
  assert.equal(after.count, 0);

  const entries = await db.select().from(agentAuditEntries);
  assert.deepEqual(entries.map((entry) => [entry.operationId, entry.surface]).sort(), [
    ["change_agent_memory", "mcp"],
    ["delete_agent_memory", "mcp"],
    ["save_agent_memory", "mcp"],
  ]);
});

test("with the flag off, the memory operations refuse", async () => {
  await assert.rejects(
    () => run("list_agent_memory", {}, false),
    (error) => error instanceof McpOperationError,
  );
});
