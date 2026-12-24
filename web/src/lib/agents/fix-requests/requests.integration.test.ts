import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import { createAgentCardsService } from "@/lib/agents/cards/core-service";
import { memberActions } from "@/lib/agents/cards/domain";
import { type CardStore, createDrizzleCardStore } from "@/lib/agents/cards/store";
import { buildRegistry, type McpOperation } from "@/lib/mcp/registry";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { Fix } from "@/lib/views/fixes/types";
import { catalogPublisher } from "@/lib/views/prompt-edits/apply";
import { type DecideDeps, decideFixRequest, rejectRequestOfCard } from "./decide";
import { loadFixFacts, stateOf } from "./inputs";
import { type ReconcileDeps, reconcileFixRequests } from "./reconcile";
import type { ReadyDecision } from "./stage";

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const THREAD = "44444444-4444-4444-8444-444444444444";
const FIX_ID = "craft:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_FIX = "issue:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ALICE = { id: "user-alice", name: "Alice" };
const BOB = { id: "user-bob", name: "Bob" };

type Db = ReturnType<typeof getDb>;

let client: PGlite;
let db: Db;
let store: CardStore;
let openFixes: Fix[];
let failedSources: string[];

const decideOperation = {
  id: "decide_fix_request",
  domain: "writes",
  title: "Decide a fix request",
  description: "Decide.",
  scope: "project",
  mutates: true,
  params: z.object({ requestId: z.string(), outcome: z.string() }),
  execute: async () => ({}),
} as unknown as McpOperation;

const fix = (id: string, title = "Rewrite lookup_order's description"): Fix =>
  ({
    id,
    source: "craft",
    aliases: [],
    title,
    short: title,
    why: "Fails on 12% of order lookups.",
    kindLabel: "Rewrite",
  }) as unknown as Fix;

function reconcileDeps(): ReconcileDeps {
  return {
    db,
    loadFixes: async () => ({ open: openFixes, failed: failedSources }),
    cards: createAgentCardsService({
      db,
      store,
      registryFor: async () => buildRegistry([decideOperation]),
    }),
    now: () => new Date(),
  };
}

function decideDeps(over: Partial<DecideDeps> = {}): DecideDeps {
  return {
    db,
    currentKey: async (projectId, fixId) =>
      stateOf({ id: fixId, aliases: [] }, await loadFixFacts(projectId, db)).key,
    publisher: catalogPublisher({ db, recordShipment: async () => {} }),
    now: () => new Date(),
    ...over,
  };
}

/** The tests of an approval stand on a fix that Ratel applies: none of today's sources is one. */
const reconcile = (ready: ReadyDecision = "approve") =>
  reconcileFixRequests(PROJECT, { ...reconcileDeps(), readyDecision: () => ready });
const reconcileLive = () => reconcileFixRequests(PROJECT, reconcileDeps());

async function addEvalRun(fixId: string, verdict: string, status = "completed"): Promise<string> {
  const set = await client.query<{ id: string }>(
    `insert into fix_eval_sets (project_id, fix_id, fix_kind, title, updated_at)
     values ($1, $2, 'rewrite', 'Set', now() - interval '1 hour')
     on conflict (project_id, fix_id) do update set title = excluded.title
     returning id`,
    [PROJECT, fixId],
  );
  const run = await client.query<{ id: string }>(
    `insert into fix_eval_runs (set_id, project_id, status, trigger, verdict, finished_at, created_at)
     values ($1, $2, $3, 'manual', $4, now(), clock_timestamp()) returning id`,
    [set.rows[0]?.id, PROJECT, status, status === "completed" ? verdict : null],
  );
  return run.rows[0]?.id as string;
}

async function requests(fixId = FIX_ID) {
  const result = await client.query<Record<string, unknown>>(
    "select * from fix_requests where fix_id = $1 order by created_at",
    [fixId],
  );
  return result.rows;
}

async function cards() {
  const result = await client.query<Record<string, unknown>>(
    "select * from agent_cards order by created_at",
  );
  return result.rows;
}

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
    insert into agent_threads (id, project_id, organization_id, title) values ('${THREAD}', '${PROJECT}', '${ORG}', 'Other');
  `);
  db = drizzle(client) as unknown as Db;
  store = createDrizzleCardStore(db);
});

beforeEach(async () => {
  await client.exec(`
    delete from fix_requests; delete from agent_cards; delete from fix_eval_sets;
    delete from fix_drafts; delete from fix_shipments;
    delete from agent_threads where id <> '${THREAD}';
  `);
  openFixes = [fix(FIX_ID)];
  failedSources = [];
});

after(async () => {
  await client.close();
});

test("a drafted fix opens no request: the work goes on without a card", async () => {
  const report = await reconcile();
  assert.deepEqual(report, { opened: 0, closed: 0, posted: 0 });
  assert.equal((await cards()).length, 0);
});

test("a ready fix opens one request and one linked card, however often it runs", async () => {
  await addEvalRun(FIX_ID, "better");
  await Promise.all([reconcile(), reconcile()]);
  await reconcile();
  const rows = await requests();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.status, "open");
  assert.equal(rows[0]?.decision, "approve");
  const [card, ...rest] = await cards();
  assert.equal(rest.length, 0);
  assert.equal(rows[0]?.card_id, card?.id);
  assert.equal(card?.kind, "proposal");
  assert.equal(card?.dedupe_key, `fix:${FIX_ID}:approve`);
  assert.deepEqual(card?.visual, [{ type: "fix", fixId: FIX_ID }]);
  assert.deepEqual(card?.action, {
    operationId: "decide_fix_request",
    params: { requestId: rows[0]?.id, outcome: "approved" },
  });
  assert.match(String(card?.title), /^Approve fix: /);
  assert.ok(((card?.evidence ?? []) as unknown[]).length > 0);
});

test("a ready fix that Ratel does not apply asks for a hand-off: its card asks no approval", async () => {
  await addEvalRun(FIX_ID, "better");
  await Promise.all([reconcileLive(), reconcileLive()]);
  const [request, ...more] = await requests();
  assert.equal(more.length, 0);
  assert.equal(request?.decision, "handoff");
  assert.match(String(request?.question), /coding agent/);
  const [card] = await cards();
  assert.equal(request?.card_id, card?.id);
  assert.equal(card?.dedupe_key, `fix:${FIX_ID}:handoff`);
  assert.match(String(card?.title), /^Hand off fix: /);
  assert.doesNotMatch(`${card?.title} ${card?.summary}`, /approve/i);
  assert.deepEqual(card?.action, {
    operationId: "decide_fix_request",
    params: { requestId: request?.id, outcome: "handed_off" },
  });
});

test("handing a fix off resolves its request and card once, records who and when, and applies it", async () => {
  await addEvalRun(FIX_ID, "better");
  await reconcileLive();
  const [request] = await requests();
  const handOff = (actor: typeof ALICE, outcome: "handed_off" | "approved" | "rejected") =>
    decideFixRequest(
      { projectId: PROJECT, requestId: String(request?.id), outcome, actor, via: "ui" },
      decideDeps(),
    );
  for (const wrong of ["approved", "rejected"] as const) {
    const refused = await handOff(ALICE, wrong);
    assert.ok(!refused.ok && refused.error === "invalid", wrong);
  }
  const results = await Promise.all([handOff(ALICE, "handed_off"), handOff(BOB, "handed_off")]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  const [row] = await requests();
  assert.equal(row?.status, "resolved");
  assert.equal(row?.outcome, "handed_off");
  assert.ok(row?.decided_by && row?.decided_at);
  const [card] = await cards();
  assert.equal(card?.status, "resolved");
  assert.equal(card?.resolved_by, row?.decided_by);

  // Handed off, not applying: Ratel applies nothing. It stays so until it is marked shipped.
  assert.equal(stateOf(fix(FIX_ID), await loadFixFacts(PROJECT, db)).stage, "handed_off");
  await reconcileLive();
  assert.equal((await requests()).length, 1);
  await client.query(
    "insert into fix_shipments (project_id, fix_id, version, shipped_by) values ($1, $2, 'v2', 'alice')",
    [PROJECT, FIX_ID],
  );
  assert.equal(stateOf(fix(FIX_ID), await loadFixFacts(PROJECT, db)).stage, "shipped");
});

test("dismissing a hand-off card leaves its request open: a rejection of its card is not the fix's", async () => {
  await addEvalRun(FIX_ID, "better");
  await reconcileLive();
  const [request] = await requests();
  const rejected = await store.resolve(PROJECT, String(request?.card_id), {
    type: "reject",
    by: BOB.id,
    name: BOB.name,
    via: "ui",
    at: new Date(),
  });
  assert.ok(rejected.ok);
  assert.equal(await rejectRequestOfCard(rejected.card, decideDeps()), null);
  assert.equal((await requests())[0]?.status, "open");
});

test("the posted hand-off card offers no reject on any surface: Dismiss is the member's own skip", async () => {
  await addEvalRun(FIX_ID, "better");
  await reconcileLive();
  const [request] = await requests();
  const card = await store.getCard(PROJECT, String(request?.card_id));
  assert.ok(card);
  assert.deepEqual(memberActions(card), ["accept", "skip", "defer"]);
});

test("approving on the panel resolves the request and its card once; a second decision conflicts", async () => {
  await addEvalRun(FIX_ID, "better");
  await reconcile();
  const [request] = await requests();
  const decide = (actor: typeof ALICE) =>
    decideFixRequest(
      {
        projectId: PROJECT,
        requestId: String(request?.id),
        outcome: "approved",
        actor,
        via: "ui",
      },
      decideDeps(),
    );
  const results = await Promise.all([decide(ALICE), decide(BOB)]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  const lost = results.find((result) => !result.ok);
  assert.ok(lost && !lost.ok && lost.error === "conflict");
  assert.match(lost.message, /Already decided by (Alice|Bob)/);

  const [row] = await requests();
  assert.equal(row?.status, "resolved");
  assert.equal(row?.outcome, "approved");
  const [card] = await cards();
  assert.equal(card?.status, "resolved");
  assert.equal(card?.outcome, "accepted");
  assert.equal(card?.resolved_by, row?.decided_by);
  assert.equal(card?.resolved_via, "ui");

  // The fix is applying now: no new request, no new card.
  const state = stateOf(fix(FIX_ID), await loadFixFacts(PROJECT, db));
  assert.equal(state.stage, "applying");
  await reconcile();
  assert.equal((await requests()).length, 1);
  assert.equal((await cards()).length, 1);
});

test("a fix that moves makes its request stale, closes it as obsolete and opens a new one", async () => {
  await addEvalRun(FIX_ID, "better");
  await reconcile();
  const [first] = await requests();
  await addEvalRun(FIX_ID, "better");

  const stale = await decideFixRequest(
    {
      projectId: PROJECT,
      requestId: String(first?.id),
      outcome: "approved",
      actor: ALICE,
      via: "ui",
    },
    decideDeps(),
  );
  assert.ok(!stale.ok && stale.error === "stale");
  assert.equal((await requests())[0]?.status, "open");

  await reconcile();
  const [old, fresh] = await requests();
  assert.equal(old?.status, "closed");
  assert.equal(old?.close_reason, "obsolete");
  assert.equal(fresh?.status, "open");
  const [oldCard, newCard] = await cards();
  assert.equal(oldCard?.status, "superseded");
  assert.equal(newCard?.status, "open");
  assert.equal(fresh?.card_id, newCard?.id);
});

test("a rejected card rejects its request; the same version is not asked again, a new one is", async () => {
  await addEvalRun(FIX_ID, "better");
  await reconcile();
  const [request] = await requests();
  const resolved = await store.resolve(PROJECT, String(request?.card_id), {
    type: "reject",
    by: BOB.id,
    name: BOB.name,
    via: "slack",
    at: new Date(),
  });
  assert.ok(resolved.ok);
  const rejected = await rejectRequestOfCard(resolved.card, decideDeps());
  assert.ok(rejected?.ok);
  const [row] = await requests();
  assert.equal(row?.outcome, "rejected");
  assert.equal(row?.decided_by, BOB.id);
  assert.equal(row?.decided_via, "slack");

  await reconcile();
  assert.equal((await requests()).length, 1);
  // A later decision on the same fix: a new eval opens a new request; the past one stays.
  await addEvalRun(FIX_ID, "better");
  await reconcile();
  const rows = await requests();
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.outcome, "rejected");
  assert.equal(rows[1]?.status, "open");
});

test("a card being accepted is decided through its call, in the name of the member who accepted it", async () => {
  await addEvalRun(FIX_ID, "better");
  await reconcile();
  const [request] = await requests();
  const accepted = await store.resolve(PROJECT, String(request?.card_id), {
    type: "accept",
    by: ALICE.id,
    name: ALICE.name,
    via: "mcp",
    at: new Date(),
  });
  assert.ok(accepted.ok);
  const direct = await decideFixRequest(
    {
      projectId: PROJECT,
      requestId: String(request?.id),
      outcome: "approved",
      actor: BOB,
      via: "ui",
    },
    decideDeps(),
  );
  assert.ok(!direct.ok && direct.error === "conflict");
  const viaCard = await decideFixRequest(
    {
      projectId: PROJECT,
      requestId: String(request?.id),
      outcome: "approved",
      actor: { id: "project-agent", name: null, projectAgent: true },
      via: "mcp",
    },
    decideDeps(),
  );
  assert.ok(viaCard.ok);
  assert.equal(viaCard.request.decidedBy, ALICE.id);
  assert.equal(viaCard.request.decidedVia, "mcp");
  // The card ends by its own accept.
  assert.equal((await cards())[0]?.status, "applying");
});

test("a fix that leaves review closes its request and expires its card; a restore asks again", async () => {
  await addEvalRun(FIX_ID, "better");
  await reconcile();
  openFixes = [];
  await reconcile();
  const [row] = await requests();
  assert.equal(row?.status, "closed");
  assert.equal(row?.close_reason, "fix_left_review");
  assert.equal((await cards())[0]?.status, "expired");

  openFixes = [fix(FIX_ID)];
  await reconcile();
  const rows = await requests();
  assert.equal(rows.length, 2);
  assert.equal(rows[1]?.status, "open");
});

test("a fix that goes back to testing closes its request", async () => {
  await addEvalRun(FIX_ID, "better");
  await reconcile();
  await addEvalRun(FIX_ID, "better", "queued");
  await reconcile();
  const [row] = await requests();
  assert.equal(row?.close_reason, "fix_left_review");
});

test("a fix of a source that could not be read keeps its request", async () => {
  await addEvalRun(FIX_ID, "better");
  await reconcile();
  openFixes = [];
  failedSources = ["craft"];
  await reconcile();
  assert.equal((await requests())[0]?.status, "open");
});

test("a blocked fix asks for input on its panel; its card only points there; the answer is kept", async () => {
  await client.query(
    `insert into fix_drafts (project_id, fix_id, status, created_by) values ($1, $2, 'budget_refused', 'system')`,
    [PROJECT, FIX_ID],
  );
  await reconcile();
  const [request] = await requests();
  assert.equal(request?.decision, "input");
  assert.match(String(request?.question), /budget/);
  const [card] = await cards();
  assert.equal(card?.kind, "notification");
  assert.equal(card?.action, null);
  assert.deepEqual(card?.visual, [{ type: "fix", fixId: FIX_ID }]);
  const decide = (outcome: "approved" | "input_given", input?: string) =>
    decideFixRequest(
      {
        projectId: PROJECT,
        requestId: String(request?.id),
        outcome,
        ...(input !== undefined ? { input } : {}),
        actor: ALICE,
        via: "mcp",
      },
      decideDeps(),
    );
  const wrong = await decide("approved");
  assert.ok(!wrong.ok && wrong.error === "invalid");
  const empty = await decide("input_given", "  ");
  assert.ok(!empty.ok && empty.error === "invalid");
  const given = await decide("input_given", "Budget raised to $5 a day.");
  assert.ok(given.ok);
  assert.equal(given.request.input, "Budget raised to $5 a day.");
  assert.equal((await cards())[0]?.status, "acknowledged");
  // The same version is not asked again.
  await reconcile();
  assert.equal((await requests()).length, 1);
});

test("the Project Agent decides only through a member's accept of the card", async () => {
  await addEvalRun(FIX_ID, "better");
  await reconcile();
  const [request] = await requests();
  const byAgent = await decideFixRequest(
    {
      projectId: PROJECT,
      requestId: String(request?.id),
      outcome: "approved",
      actor: { id: "project-agent", name: null, projectAgent: true },
      via: "mcp",
    },
    decideDeps(),
  );
  assert.ok(!byAgent.ok && byAgent.error === "forbidden");
  assert.equal((await requests())[0]?.status, "open");
  assert.equal((await cards())[0]?.status, "open");
});

test("a refused member leaves the request open; an unrelated card stays as it is", async () => {
  await client.query(
    `insert into agent_cards (project_id, organization_id, kind, severity, title, summary, thread_id)
     values ($1, $2, 'notification', 'info', 'Other', 'Unrelated.', $3)`,
    [PROJECT, ORG, THREAD],
  );
  await addEvalRun(FIX_ID, "better");
  openFixes = [fix(FIX_ID), fix(OTHER_FIX, "Other fix")];
  await reconcile();
  const [request] = await requests();
  const refused = await decideFixRequest(
    {
      projectId: PROJECT,
      requestId: String(request?.id),
      outcome: "approved",
      actor: BOB,
      via: "ui",
    },
    decideDeps({ refusal: async () => "You cannot accept this card: you are a viewer." }),
  );
  assert.ok(!refused.ok && refused.error === "forbidden");
  assert.equal((await requests())[0]?.status, "open");

  openFixes = [];
  await reconcile();
  const unrelated = (await cards()).find((card) => card.title === "Other");
  assert.equal(unrelated?.status, "open");
  assert.equal((await requests(OTHER_FIX)).length, 0);
});
