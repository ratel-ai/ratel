import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import type { AgentCardInput, AgentCardsPort } from "@/lib/contracts/agent-cards";
import { buildRegistry, type McpOperation } from "@/lib/mcp/registry";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { createAgentCardsService } from "./core-service";
import { type CardStore, createDrizzleCardStore } from "./store";

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT = "33333333-3333-4333-8333-333333333333";
const MISSING_PROJECT = "99999999-9999-4999-8999-999999999999";

let client: PGlite;
let store: CardStore;
let service: AgentCardsPort;

const operation = (over: Partial<McpOperation>): McpOperation =>
  ({
    id: "change_scorer",
    domain: "evals",
    title: "Change a scorer",
    description: "Change a scorer.",
    scope: "project",
    mutates: true,
    params: z.object({ name: z.string(), token: z.string().optional() }),
    secretParams: ["token"],
    execute: async () => ({}),
    ...over,
  }) as McpOperation;

const registry = buildRegistry([
  operation({}),
  operation({ id: "list_scorers", mutates: false, params: z.object({}) }),
]);

const notification = (over: Partial<AgentCardInput> = {}): AgentCardInput => ({
  projectId: PROJECT,
  kind: "notification",
  severity: "info",
  title: "Refund answers got slower",
  summary: "The p95 of refund answers doubled this week.",
  evidence: [{ label: "p95 this week", value: "8.2 s" }],
  ...over,
});

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'Agent', 'agent'),
      ('${OTHER_PROJECT}', '${ORG}', 'Other', 'other');
  `);
  const db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  store = createDrizzleCardStore(db);
  service = createAgentCardsService({ db, store, registryFor: async () => registry });
});

beforeEach(async () => {
  await client.exec("delete from agent_cards; delete from agent_threads");
});

after(async () => {
  await client.close();
});

test("a posted card is the Project Agent's, in a new thread that no member opened", async () => {
  const posted = await service.post(notification({ why: "Members wait." }));
  assert.ok(posted.ok && posted.outcome === "created");
  const card = await store.getCard(PROJECT, posted.card.id);
  assert.equal(card?.agent, "project");
  assert.equal(card?.organizationId, ORG);
  assert.equal(card?.status, "open");
  assert.equal(card?.privateTo, null);
  assert.equal(card?.runJobId, null);
  assert.equal(card?.why, "Members wait.");
  assert.equal(posted.card.why, "Members wait.");
  assert.deepEqual(posted.card.evidence, [{ label: "p95 this week", value: "8.2 s" }]);
  assert.equal(posted.card.visual, null);

  const threads = await client.query<Record<string, unknown>>(
    "select id, agent, created_by, private_to, title, status from agent_threads",
  );
  assert.equal(threads.rows.length, 1);
  assert.deepEqual(threads.rows[0], {
    id: card?.threadId,
    agent: "project",
    created_by: null,
    private_to: null,
    title: "Refund answers got slower",
    status: "idle",
  });
  const messages = await client.query<{ author: string; author_id: string | null }>(
    "select author, author_id, author_name from agent_messages",
  );
  assert.deepEqual(
    messages.rows.map((row) => row.author),
    ["agent"],
  );
  assert.equal(messages.rows[0]?.author_id, null);
  // No member's message and no routine run: the origin line says only when.
  assert.equal((await store.origins([posted.card.id])).size, 0);
});

test("no daily cap and no minimum severity hold a posted card back", async () => {
  const seen: Array<{ dailyCap: number; minSeverity: string }> = [];
  const db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  const spied = createAgentCardsService({
    db,
    store: {
      ...store,
      recordFinding: (input, limits) => {
        seen.push({ dailyCap: limits.dailyCap, minSeverity: limits.minSeverity });
        return store.recordFinding(input, limits);
      },
    },
    registryFor: async () => registry,
  });
  const posted = await spied.post(notification());
  assert.ok(posted.ok);
  assert.deepEqual(seen, [{ dailyCap: Number.MAX_SAFE_INTEGER, minSeverity: "info" }]);
});

test("a proposal holds a call of the Project Agent's toolset, without its secret params", async () => {
  const posted = await service.post(
    notification({
      kind: "proposal",
      action: { operationId: "change_scorer", params: { name: "refunds", token: "s3cret" } },
    }),
  );
  assert.ok(posted.ok);
  assert.deepEqual(posted.card.action, {
    operationId: "change_scorer",
    params: { name: "refunds" },
  });
});

test("a refused card leaves no thread", async () => {
  const refusals = [
    [notification({ projectId: MISSING_PROJECT }), "not_found"],
    [notification({ kind: "proposal" }), "invalid"],
    [notification({ action: { operationId: "change_scorer", params: { name: "x" } } }), "invalid"],
    [notification({ title: " " }), "invalid"],
    [notification({ visual: [{ type: "picture" }] }), "invalid"],
    [
      notification({ kind: "proposal", action: { operationId: "drop_all", params: {} } }),
      "unknown_operation",
    ],
    [
      notification({ kind: "proposal", action: { operationId: "list_scorers", params: {} } }),
      "not_an_action",
    ],
    [
      notification({ kind: "proposal", action: { operationId: "change_scorer", params: {} } }),
      "invalid_params",
    ],
  ] as const;
  for (const [input, error] of refusals) {
    const posted = await service.post(input);
    assert.equal(posted.ok, false, error);
    assert.ok(!posted.ok && posted.error === error, `${error}: ${JSON.stringify(posted)}`);
  }
  const threads = await client.query("select id from agent_threads");
  assert.equal(threads.rows.length, 0);
});

test("a card with the dedupe key of an open card updates it and opens no second thread", async () => {
  const first = await service.post(notification({ dedupeKey: "refunds:p95" }));
  const second = await service.post(
    notification({ dedupeKey: "refunds:p95", summary: "The p95 tripled." }),
  );
  assert.ok(first.ok && second.ok);
  assert.equal(second.outcome, "updated");
  assert.equal(second.card.id, first.card.id);
  assert.equal(second.card.summary, "The p95 tripled.");
  const threads = await client.query("select id from agent_threads");
  assert.equal(threads.rows.length, 1);
});

test("list gives the project's shared cards, the last changed first", async () => {
  const older = await service.post(notification({ title: "Older" }));
  const newer = await service.post(notification({ title: "Newer" }));
  await client.exec(`
    insert into agent_threads (id, project_id, organization_id, title)
    values ('44444444-4444-4444-8444-444444444444', '${PROJECT}', '${ORG}', 'Ask');
  `);
  await store.recordFinding(
    {
      projectId: PROJECT,
      organizationId: ORG,
      threadId: "44444444-4444-4444-8444-444444444444",
      runJobId: null,
      kind: "notification",
      severity: "low",
      title: "Private answer",
      summary: "Only Ana sees it.",
      evidence: [],
      privateTo: "ana",
    },
    { dailyCap: 10, minSeverity: "info", dayStart: new Date(0) },
  );
  assert.ok(older.ok && newer.ok);
  const cards = await service.list(PROJECT, { limit: 10 });
  assert.deepEqual(
    cards.map((card) => card.title),
    ["Newer", "Older"],
  );
  assert.deepEqual(await service.list(OTHER_PROJECT, { limit: 10 }), []);
});

test("expire closes an open card of the project once", async () => {
  const posted = await service.post(notification());
  assert.ok(posted.ok);
  const elsewhere = await service.expire(OTHER_PROJECT, posted.card.id);
  assert.ok(!elsewhere.ok && elsewhere.error === "not_found");

  const expired = await service.expire(PROJECT, posted.card.id);
  assert.ok(expired.ok);
  assert.equal(expired.card.status, "expired");

  const again = await service.expire(PROJECT, posted.card.id);
  assert.ok(!again.ok && again.error === "not_open");
});
