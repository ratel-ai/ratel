import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { type AuditStore, createDrizzleAuditStore } from "@/lib/agents/audit/store";
import { agentAuditEntries } from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  changeAgentMemory,
  deleteAgentMemory,
  listAgentMemory,
  type MemoryActionDeps,
  saveAgentMemory,
} from "./actions";
import { createDrizzleMemoryStore, type MemoryStore } from "./store";

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-11-30T10:00:00Z");

let client: PGlite;
let db: ReturnType<typeof getDb>;
let store: MemoryStore;
let audit: AuditStore;
/** The projects whose agent pages a write invalidated, in order. */
let invalidated: string[] = [];

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
  `);
  db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  store = createDrizzleMemoryStore(db);
  audit = createDrizzleAuditStore(db);
});

beforeEach(async () => {
  await client.exec("delete from agent_memory_items; delete from agent_audit_entries");
  invalidated = [];
});

after(async () => {
  await client.close();
});

function deps(user: "ana" | "ben", options: { restricted?: boolean } = {}): MemoryActionDeps {
  return {
    getSession: async () => ({
      user: { id: user, externalId: user, name: user === "ana" ? "Ana" : "Ben" },
    }),
    findProjectScope: async (projectId) =>
      projectId === PROJECT ? { project: { id: PROJECT }, organization: { id: ORG } } : null,
    isRestricted: async () => options.restricted ?? false,
    store,
    audit,
    surface: "ui",
    invalidate: (projectId) => invalidated.push(projectId),
    now: () => NOW,
  };
}

const auditOps = async () =>
  (await db.select().from(agentAuditEntries)).map((entry) => entry.operationId).sort();

test("a member sees the project's items and only their own user items", async () => {
  await saveAgentMemory(
    { projectId: PROJECT, scope: "project", content: "Errors above 2% matter." },
    deps("ana"),
  );
  await saveAgentMemory(
    { projectId: PROJECT, scope: "user", content: "Ana reads in Italian." },
    deps("ana"),
  );
  await saveAgentMemory(
    { projectId: PROJECT, scope: "user", content: "Ben wants short answers." },
    deps("ben"),
  );

  const ben = await listAgentMemory({ projectId: PROJECT }, deps("ben"));
  assert.ok(ben.ok);
  assert.deepEqual(ben.items.map((item) => item.content).sort(), [
    "Ben wants short answers.",
    "Errors above 2% matter.",
  ]);
  const own = await listAgentMemory({ projectId: PROJECT, scope: "user" }, deps("ana"));
  assert.ok(own.ok);
  assert.deepEqual(
    own.items.map((item) => item.content),
    ["Ana reads in Italian."],
  );
});

test("a member edits and deletes a project item, and each change is audited", async () => {
  const saved = await saveAgentMemory(
    { projectId: PROJECT, content: "The checkout agent is the main one." },
    deps("ana"),
  );
  assert.ok(saved.ok);
  assert.deepEqual(
    { scope: saved.item.scope, source: saved.item.source, author: saved.item.authorName },
    { scope: "project", source: "user", author: "Ana" },
  );

  const changed = await changeAgentMemory(
    { projectId: PROJECT, itemId: saved.item.id, content: "The support agent is the main one." },
    deps("ben"),
  );
  assert.ok(changed.ok);
  assert.equal(changed.item.content, "The support agent is the main one.");

  const deleted = await deleteAgentMemory(
    { projectId: PROJECT, itemId: saved.item.id },
    deps("ben"),
  );
  assert.ok(deleted.ok);
  const left = await listAgentMemory({ projectId: PROJECT }, deps("ana"));
  assert.deepEqual(left.ok && left.items, []);
  assert.deepEqual(await auditOps(), [
    "change_agent_memory",
    "delete_agent_memory",
    "save_agent_memory",
  ]);
  const [entry] = await db
    .select()
    .from(agentAuditEntries)
    .where(eq(agentAuditEntries.operationId, "change_agent_memory"));
  assert.ok(entry);
  assert.deepEqual(
    {
      approver: entry.approverName,
      before: (entry.before as { content?: string }).content,
      after: (entry.after as { content?: string }).content,
    },
    {
      approver: "Ben",
      before: "The checkout agent is the main one.",
      after: "The support agent is the main one.",
    },
  );
});

test("a member cannot see or change another member's user item, and their own is not audited", async () => {
  const saved = await saveAgentMemory(
    { projectId: PROJECT, scope: "user", content: "Ana reads in Italian." },
    deps("ana"),
  );
  assert.ok(saved.ok);
  const byBen = await changeAgentMemory(
    { projectId: PROJECT, itemId: saved.item.id, content: "changed" },
    deps("ben"),
  );
  assert.deepEqual(byBen, { ok: false, error: "This memory item does not exist." });
  const deleteByBen = await deleteAgentMemory(
    { projectId: PROJECT, itemId: saved.item.id },
    deps("ben"),
  );
  assert.equal(deleteByBen.ok, false);

  const byAna = await changeAgentMemory(
    { projectId: PROJECT, itemId: saved.item.id, content: "Ana reads in English." },
    deps("ana"),
  );
  assert.ok(byAna.ok);
  assert.deepEqual(await auditOps(), []);
});

test("a support session may look but not write, and bad input is refused", async () => {
  const restricted = await saveAgentMemory(
    { projectId: PROJECT, content: "x" },
    deps("ana", { restricted: true }),
  );
  assert.equal(restricted.ok, false);
  const empty = await saveAgentMemory({ projectId: PROJECT, content: "  " }, deps("ana"));
  assert.equal(empty.ok, false);
});

test("an expired item no longer counts", async () => {
  const saved = await saveAgentMemory({ projectId: PROJECT, content: "Old fact." }, deps("ana"));
  assert.ok(saved.ok);
  await changeAgentMemory(
    { projectId: PROJECT, itemId: saved.item.id, expiresAt: "2026-11-29T00:00:00Z" },
    deps("ana"),
  );
  const listed = await listAgentMemory({ projectId: PROJECT }, deps("ana"));
  assert.ok(listed.ok);
  assert.deepEqual(listed.items, []);
});

test("a save, a change and a delete invalidate the agent's pages; a list and a refusal do not", async () => {
  const saved = await saveAgentMemory(
    { projectId: PROJECT, scope: "project", content: "Errors above 2% matter." },
    deps("ana"),
  );
  assert.ok(saved.ok);
  assert.deepEqual(invalidated, [PROJECT]);

  await listAgentMemory({ projectId: PROJECT }, deps("ana"));
  await saveAgentMemory({ projectId: PROJECT, scope: "project", content: "" }, deps("ana"));
  await saveAgentMemory(
    { projectId: PROJECT, scope: "project", content: "Not now." },
    deps("ana", { restricted: true }),
  );
  await changeAgentMemory({ projectId: PROJECT, itemId: saved.item.id }, deps("ana"));
  assert.deepEqual(invalidated, [PROJECT]);

  const changed = await changeAgentMemory(
    { projectId: PROJECT, itemId: saved.item.id, content: "Errors above 3% matter." },
    deps("ana"),
  );
  assert.ok(changed.ok);
  const deleted = await deleteAgentMemory(
    { projectId: PROJECT, itemId: saved.item.id },
    deps("ana"),
  );
  assert.ok(deleted.ok);
  assert.deepEqual(invalidated, [PROJECT, PROJECT, PROJECT]);
});
