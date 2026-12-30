import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import { type AuditStore, createDrizzleAuditStore } from "@/lib/agents/audit/store";
import { approverRefusal } from "@/lib/agents/cards/rights";
import { setupCards } from "@/lib/agents/cards/setup";
import { type CardStore, createDrizzleCardStore } from "@/lib/agents/cards/store";
import { NO_SETUP } from "@/lib/console/onboarding/plan/setup";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { McpOperationError } from "@/lib/mcp/errors";
import { buildRegistry, defineOperation, type OperationContext } from "@/lib/mcp/registry";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { getLogger } from "@/lib/platform/logger";
import { agentCardOperations } from "./agent-cards";

/** A coding agent lists the cards and resolves one through MCP (spec 9.5). */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const THREAD = "44444444-4444-4444-8444-444444444444";

let client: PGlite;
let store: CardStore;
let audit: AuditStore;
const ran: string[] = [];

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
    insert into projects (id, organization_id, name, slug, trace_turns_built_through) values ('${PROJECT}', '${ORG}', 'Agent', 'agent', now());
    insert into agent_threads (id, project_id, organization_id, title) values ('${THREAD}', '${PROJECT}', '${ORG}', 'Scorers');
  `);
  const db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  store = createDrizzleCardStore(db);
  audit = createDrizzleAuditStore(db);
});

after(async () => {
  await client.close();
});

/** The Project Agent's operations as the cards here hold them: one needs `evals:write`. */
const agentRegistry = buildRegistry(
  [
    { id: "change_scorer", apiKeyScope: undefined },
    { id: "run_eval", apiKeyScope: "evals:write" as const },
  ].map(({ id, apiKeyScope }) =>
    defineOperation({
      id,
      domain: "writes",
      title: id,
      description: id,
      scope: "project",
      mutates: true,
      ...(apiKeyScope ? { apiKeyScope } : {}),
      params: z.object({ projectId: z.string().optional(), name: z.string() }),
      execute: async () => ({ data: {} }),
    }),
  ),
);

function operations(withSetup = false) {
  const list = agentCardOperations({
    cardLook: async ({ organizationId, projectId, actor }) =>
      organizationId === ORG && projectId === PROJECT && actor === "user_ana" ? "deck" : "plain",
    cardDeps: (access, approver) => ({
      ...access,
      store,
      ...(withSetup
        ? {
            setup: setupCards(drizzle(client) as unknown as ReturnType<typeof getDb>, {
              setup: async () => ({ ...NO_SETUP, established: true }),
              steps: () => ["github"],
              skipSteps: async () => assert.fail("the offer is dismissed, not skipped"),
              rights: approver,
              restricted: access.isRestricted,
              appReady: async () => true,
            }),
          }
        : {}),
      audit,
      checkApprover: async (card, subject) =>
        approverRefusal(card, await approver(subject), {
          registry: agentRegistry,
          organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
        }),
      applyOperation: async (card) => {
        ran.push(card.action?.operationId ?? "");
        return { ok: true, data: { id: "scorer-1" } };
      },
      postToThread: async () => {},
      surface: "mcp",
      now: () => new Date("2026-11-30T10:00:00Z"),
    }),
  });
  return new Map(list.map((operation) => [operation.id, operation]));
}

async function run(id: string, params: Record<string, unknown>, as: OperationContext = ctx) {
  const operation = operations().get(id);
  assert.ok(operation, id);
  return operation.execute(as, operation.params.parse({ projectId: PROJECT, ...params }));
}

const ben: OperationContext = {
  ...ctx,
  auth: { ...auth, externalUserId: "user_ben", userId: "u-2" },
};
const apiKey: OperationContext = {
  ...ctx,
  auth: {
    kind: "api-key",
    projectId: PROJECT,
    apiKeyId: "key-1",
    scopes: ["*"],
    organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
  },
};

test("list_agent_cards then resolve_agent_card accepts one, audited with the surface mcp", async () => {
  const made = await store.recordFinding(
    {
      projectId: PROJECT,
      organizationId: ORG,
      threadId: THREAD,
      runJobId: null,
      kind: "proposal",
      severity: "high",
      title: "Add a refunds scorer",
      summary: "Refund answers are not scored.",
      evidence: [],
      action: { operationId: "change_scorer", params: { name: "refunds" } },
    },
    { dailyCap: 10, minSeverity: "low", dayStart: new Date(0) },
  );
  assert.ok(made.outcome === "created");

  const listed = (await run("list_agent_cards", {})).data as {
    count: number;
    cards: Array<{ id: string; actions: string[]; threadHref: string }>;
  };
  assert.equal(listed.count, 1);
  const views = await Promise.all(
    [ctx, { ...ctx, forView: true }].map(
      async (as) => (await run("list_agent_cards", {}, as)).view,
    ),
  );
  assert.deepEqual(views, [undefined, { look: "deck" }], "only a view reads the look of the cards");
  assert.deepEqual(listed.cards[0]?.actions, ["accept", "reject", "skip", "defer"]);
  assert.equal(listed.cards[0]?.threadHref, `/project/${PROJECT}/agent?thread=${THREAD}`);

  const accepted = (await run("resolve_agent_card", { cardId: made.card.id, action: "accept" }))
    .data as { status: string; resolution: { by: string; via: string } };
  assert.equal(accepted.status, "resolved");
  assert.deepEqual(
    { by: accepted.resolution.by, via: accepted.resolution.via },
    { by: "user_ana", via: "mcp" },
  );
  assert.deepEqual(ran, ["change_scorer"]);
  const [entry] = await audit.listForCard(made.card.id);
  assert.equal(entry?.surface, "mcp");
  assert.equal(entry?.approverId, "user_ana");

  await assert.rejects(
    run("resolve_agent_card", { cardId: made.card.id, action: "reject" }),
    (error: unknown) =>
      error instanceof McpOperationError &&
      error.code === "conflict" &&
      /^Already resolved by A member, through MCP: accepted through MCP/.test(error.message),
  );
  const read = (await run("get_agent_card", { cardId: made.card.id })).data as {
    myState: { status: string };
  };
  assert.equal(read.myState.status, "resolved_by_me");
});

test("resolve_agent_card with seen: a card rewritten since get_agent_card is a conflict", async () => {
  const finding = {
    projectId: PROJECT,
    organizationId: ORG,
    threadId: THREAD,
    runJobId: null,
    kind: "proposal" as const,
    severity: "high" as const,
    title: "Add a returns scorer",
    summary: "Return answers are not scored.",
    evidence: [],
    action: { operationId: "change_scorer", params: { name: "returns" } },
    dedupeKey: "returns",
  };
  const limits = { dailyCap: 10, minSeverity: "low" as const, dayStart: new Date(0) };
  const made = await store.recordFinding(finding, limits);
  assert.ok(made.outcome === "created");
  const read = (await run("get_agent_card", { cardId: made.card.id })).data as { seen: string };
  await store.recordFinding({ ...finding, summary: "Rewritten meanwhile." }, limits);
  const ranBefore = ran.length;

  await assert.rejects(
    run("resolve_agent_card", { cardId: made.card.id, action: "accept", seen: read.seen }),
    (error: unknown) =>
      error instanceof McpOperationError &&
      error.code === "conflict" &&
      /changed since you read it/.test(error.message),
  );
  assert.equal(ran.length, ranBefore);
});

test("get_agent_card and resolve_agent_card take the short id: the first 8 characters of the card id", async () => {
  const made = await store.recordFinding(
    {
      projectId: PROJECT,
      organizationId: ORG,
      threadId: THREAD,
      runJobId: null,
      kind: "notification",
      severity: "low",
      title: "Refund answers got slower",
      summary: "The p95 doubled.",
      evidence: [],
    },
    { dailyCap: 10, minSeverity: "low", dayStart: new Date(0) },
  );
  assert.ok(made.outcome === "created");
  const shortId = made.card.id.slice(0, 8);

  const read = (await run("get_agent_card", { cardId: shortId })).data as { id: string };
  assert.equal(read.id, made.card.id);
  const upper = (await run("get_agent_card", { cardId: shortId.toUpperCase() })).data as {
    id: string;
  };
  assert.equal(upper.id, made.card.id);
  const full = (await run("get_agent_card", { cardId: made.card.id })).data as { id: string };
  assert.equal(full.id, made.card.id, "the full id still works");

  const acked = (await run("resolve_agent_card", { cardId: shortId, action: "ack" })).data as {
    id: string;
    status: string;
  };
  assert.deepEqual(acked, { ...acked, id: made.card.id, status: "acknowledged" });

  await assert.rejects(
    run("get_agent_card", { cardId: "00000000" }),
    (error: unknown) => error instanceof McpOperationError && error.code === "not_found",
  );
  for (const cardId of ["1234567", "123456789", "zzzzzzzz"]) {
    assert.equal(operations().get("get_agent_card")?.params.safeParse({ cardId }).success, false);
  }
  assert.match(operations().get("get_agent_card")?.description ?? "", /short id/);
  assert.match(operations().get("resolve_agent_card")?.description ?? "", /short id/);
});

test("a short id that matches two cards of the project is refused, and asks for the full id", async () => {
  const ids: string[] = [];
  for (const title of ["One of two", "Two of two"]) {
    const made = await store.recordFinding(
      {
        projectId: PROJECT,
        organizationId: ORG,
        threadId: THREAD,
        runJobId: null,
        kind: "notification",
        severity: "low",
        title,
        summary: "Two cards, one short id.",
        evidence: [],
      },
      { dailyCap: 10, minSeverity: "low", dayStart: new Date(0) },
    );
    assert.ok(made.outcome === "created");
    ids.push(made.card.id);
  }
  // Random ids do not share their first 8 characters: give these two cards the same ones.
  const twins = ["cccccccc-0000-4000-8000-000000000001", "cccccccc-0000-4000-8000-000000000002"];
  await client.exec(`
    update agent_cards set id = '${twins[0]}' where id = '${ids[0]}';
    update agent_cards set id = '${twins[1]}' where id = '${ids[1]}';
  `);

  for (const [id, params] of [
    ["get_agent_card", { cardId: "cccccccc" }],
    ["resolve_agent_card", { cardId: "cccccccc", action: "ack" }],
  ] as const) {
    await assert.rejects(
      run(id, params),
      (error: unknown) =>
        error instanceof McpOperationError &&
        error.code === "invalid_params" &&
        /short id cccccccc is ambiguous/.test(error.message) &&
        /full card id/.test(error.message),
      id,
    );
  }
  const full = (await run("get_agent_card", { cardId: twins[1] })).data as { title: string };
  assert.equal(full.title, "Two of two");
});

test("a private card reaches only its member through MCP: not another member, not a project key", async () => {
  const made = await store.recordFinding(
    {
      projectId: PROJECT,
      organizationId: ORG,
      threadId: THREAD,
      runJobId: null,
      kind: "notification",
      severity: "low",
      title: "Your answer",
      summary: "The checkout alert is the noisy one.",
      evidence: [],
      privateTo: "user_ana",
    },
    { dailyCap: 10, minSeverity: "low", dayStart: new Date(0) },
  );
  assert.ok(made.outcome === "created");
  const titles = async (as: OperationContext) =>
    ((await run("list_agent_cards", {}, as)).data as { cards: Array<{ title: string }> }).cards.map(
      (card) => card.title,
    );
  assert.ok((await titles(ctx)).includes("Your answer"));
  assert.ok(!(await titles(ben)).includes("Your answer"));
  assert.ok(!(await titles(apiKey)).includes("Your answer"));
  for (const as of [ben, apiKey]) {
    await assert.rejects(
      run("get_agent_card", { cardId: made.card.id }, as),
      (error: unknown) => error instanceof McpOperationError && error.code === "not_found",
    );
  }
});

test("resolve_agent_card: a project key without the scope of the card's operation cannot accept it", async () => {
  ran.length = 0;
  const made = await store.recordFinding(
    {
      projectId: PROJECT,
      organizationId: ORG,
      threadId: THREAD,
      runJobId: null,
      kind: "proposal",
      severity: "high",
      title: "Run the refunds eval",
      summary: "Refund answers drifted.",
      evidence: [],
      action: { operationId: "run_eval", params: { name: "refunds" } },
    },
    { dailyCap: 10, minSeverity: "low", dayStart: new Date(0) },
  );
  assert.ok(made.outcome === "created");
  const narrowKey: OperationContext = {
    ...apiKey,
    auth: {
      ...(apiKey.auth as Extract<McpAuthContext, { kind: "api-key" }>),
      scopes: ["mcp:read", "mcp:write"],
    },
  };

  await assert.rejects(
    run("resolve_agent_card", { cardId: made.card.id, action: "accept" }, narrowKey),
    (error: unknown) =>
      error instanceof McpOperationError &&
      error.code === "forbidden" &&
      /^You cannot accept this card: .*"evals:write"/.test(error.message),
  );
  assert.deepEqual(ran, []);
  assert.equal((await store.getCard(PROJECT, made.card.id))?.status, "open");

  const accepted = (
    await run("resolve_agent_card", { cardId: made.card.id, action: "accept" }, apiKey)
  ).data as { status: string };
  assert.equal(accepted.status, "resolved", "a key with the scope accepts it");
  assert.deepEqual(ran, ["run_eval"]);
});

test("an admin gets Ratel's own card, out of the count; a member does not", async () => {
  const setupIds = async (as: McpAuthContext) => {
    const list = operations(true).get("list_agent_cards");
    assert.ok(list);
    const { data } = await list.execute(
      { ...ctx, auth: as },
      list.params.parse({ projectId: PROJECT }),
    );
    const { count, cards } = data as { count: number; cards: Array<{ setup: unknown }> };
    const own = cards.filter((card) => card.setup);
    assert.equal(count, cards.length - own.length);
    return own.length;
  };
  assert.ok(auth.kind === "oauth");
  const admin = { ...auth, memberships: auth.memberships.map((m) => ({ ...m, role: "admin" })) };
  assert.equal(await setupIds(admin), 1);
  assert.equal(await setupIds(auth), 0);
});
