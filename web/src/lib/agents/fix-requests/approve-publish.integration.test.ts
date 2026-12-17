import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { z } from "zod";
import { createAgentCardsService } from "@/lib/agents/cards/core-service";
import { createDrizzleCardStore } from "@/lib/agents/cards/store";
import { getPrompt, updatePrompt } from "@/lib/catalog/agent-config/queries";
import { buildRegistry, type McpOperation } from "@/lib/mcp/registry";
import { MIN_TEST_CASES } from "@/lib/views/fix-tests/domain/result";
import type { FixTestView, TestableFixes } from "@/lib/views/fix-tests/facts";
import {
  catalogPublisher,
  restorePromptEdit,
  type ShipmentInput,
} from "@/lib/views/prompt-edits/apply";
import { proposePromptEdits } from "@/lib/views/prompt-edits/draft";
import { loadPromptEditFixes } from "@/lib/views/prompt-edits/fixes";
import { promptEditProposals } from "@/lib/views/prompt-edits/schema";
import {
  failedRuns,
  fixedModel,
  GOOD_REPLY,
  PROJECT,
  PROMPT_TEXT,
  setupPromptEdits,
} from "@/lib/views/prompt-edits/test-support";
import { type DecideDeps, decideFixRequest } from "./decide";
import { loadFixFacts, stateOf } from "./inputs";
import { type ReconcileDeps, reconcileFixRequests } from "./reconcile";

/**
 * A tested Catalog prompt edit is approved and published in one explicit act (RTL-2307): the
 * request's approval publishes the exact tested candidate, in the same transaction that resolves
 * the request and its card. A publish that fails leaves the request and the card open.
 */

const NOW = new Date("2026-12-11T00:00:00Z");
const CANDIDATE = `${PROMPT_TEXT}\nNever issue a refund twice for one order.`;
const ALICE = { id: "user-alice", name: "Alice" };
const BOB = { id: "user-bob", name: "Bob" };

const decideOperation = {
  id: "decide_fix_request",
  domain: "writes",
  title: "Decide a fix request",
  description: "Decide.",
  scope: "project",
  mutates: true,
  params: z.object({ requestId: z.string(), outcome: z.string(), publish: z.boolean() }),
  execute: async () => ({}),
} as unknown as McpOperation;

function passedTest(): FixTestView {
  return {
    state: "done",
    method: null,
    gates: [
      { code: "versions", ok: true, text: "Every run read support-agent from Ratel." },
      { code: "inputs", ok: true, text: "current" },
      { code: "coverage", ok: true, text: `${MIN_TEST_CASES} cases were compared.` },
      { code: "regressions", ok: true, text: "No case regressed." },
    ],
    changed: {
      fixed: [{ caseId: "c1", name: "refund twice" }],
      regressed: [],
      unchanged: 4,
      inconclusive: 0,
    },
    cases: [],
    caseTrials: {},
    coverage: { compared: MIN_TEST_CASES, required: MIN_TEST_CASES },
    nextAction: "Every gate passes. A reviewer approves or rejects the fix.",
    passed: true,
    refusal: null,
    testId: "test-1",
    links: { comparison: null, baseline: null, candidate: null },
    trialLinks: {},
    experimentIds: ["exp-b", "exp-c"],
  };
}

const clients: PGlite[] = [];
after(async () => {
  await Promise.all(clients.map((client) => client.close()));
});

const tests = async (_projectId: string, testable: TestableFixes) =>
  new Map([...testable.keys()].map((fixId) => [fixId, passedTest()]));

/** A drafted Catalog prompt edit whose sandbox test passed: its approval request and card are open. */
async function tested() {
  const setup = await setupPromptEdits();
  const { db, client } = setup;
  clients.push(client);
  await proposePromptEdits(PROJECT, {
    db,
    runs: { failedRuns: async () => failedRuns(4) },
    model: fixedModel(GOOD_REPLY),
    now: () => NOW,
    dailyBudgetUsd: 10,
    actor: "ratel",
  });
  const [proposal] = await db.select().from(promptEditProposals);
  const store = createDrizzleCardStore(db);
  const reconcile: ReconcileDeps = {
    db,
    loadFixes: async () => ({ open: await loadPromptEditFixes(PROJECT, NOW, db), failed: [] }),
    cards: createAgentCardsService({
      db,
      store,
      registryFor: async () => buildRegistry([decideOperation]),
    }),
    now: () => new Date(),
    tests,
  };
  await reconcileFixRequests(PROJECT, reconcile);
  const [request] = (
    await client.query<{ id: string; card_id: string; question: string }>(
      "select id, card_id, question from fix_requests where status = 'open'",
    )
  ).rows;
  assert.ok(request, "the passed test opens an approval request");
  const shipments: ShipmentInput[] = [];
  const decideDeps = (over: { failShipment?: boolean } = {}): DecideDeps => ({
    db,
    currentKey: async (projectId, fixId) =>
      stateOf({ id: fixId, aliases: [] }, await loadFixFacts(projectId, db, { tests })).key,
    publisher: catalogPublisher({
      db,
      recordShipment: async (input) => {
        if (over.failShipment) throw new Error("the shipment store is down");
        shipments.push(input);
      },
    }),
    now: () => new Date(),
  });
  const approve = (actor: typeof ALICE, over: { publish?: boolean; failShipment?: boolean } = {}) =>
    decideFixRequest(
      {
        projectId: PROJECT,
        requestId: request.id,
        outcome: "approved",
        ...(over.publish === false ? {} : { publish: true }),
        actor,
        via: "ui",
      },
      decideDeps(over),
    );
  const rows = async () => ({
    request: (
      await client.query<{ status: string; outcome: string | null }>(
        "select status, outcome from fix_requests where id = $1",
        [request.id],
      )
    ).rows[0],
    card: (
      await client.query<{ status: string }>("select status from agent_cards where id = $1", [
        request.card_id,
      ])
    ).rows[0],
    proposal: (await db.select().from(promptEditProposals))[0],
    live: await getPrompt(PROJECT, String(proposal?.promptId), db),
  });
  return {
    ...setup,
    proposal: proposal!,
    request,
    approve,
    rows,
    shipments,
    decideDeps,
    store,
    reconcile: () => reconcileFixRequests(PROJECT, reconcile),
  };
}

test("the request and the card of a tested Catalog prompt edit say that approval publishes", async () => {
  const { client, request } = await tested();
  assert.match(request.question, /Approve & publish/);
  assert.match(request.question, /v2/);
  const [card] = (
    await client.query<{ title: string; action: { params: Record<string, unknown> } }>(
      "select title, action from agent_cards where id = $1",
      [request.card_id],
    )
  ).rows;
  assert.match(String(card?.title), /^Approve & publish fix: /);
  assert.deepEqual(card?.action.params, {
    requestId: request.id,
    outcome: "approved",
    publish: true,
  });
});

test("Approve & publish publishes the tested candidate once, resolves the request and the card, and keeps Restore", async () => {
  const { approve, rows, shipments, proposal, db } = await tested();
  const result = await approve(ALICE);
  assert.ok(result.ok, !result.ok ? result.message : "");
  assert.deepEqual(result.published, {
    promptId: proposal.promptId,
    promptName: "support-agent",
    version: 2,
  });
  const after = await rows();
  assert.equal(after.request?.status, "resolved");
  assert.equal(after.request?.outcome, "approved");
  assert.equal(after.card?.status, "resolved");
  assert.equal(after.proposal?.status, "published");
  assert.equal(after.proposal?.publishedVersion, "2");
  assert.equal(after.live?.version, 2);
  assert.equal(after.live?.text, CANDIDATE);
  assert.equal(shipments.length, 1);
  assert.equal(shipments[0]?.version, "support-agent v2");
  const [fix] = await loadPromptEditFixes(PROJECT, NOW, db);
  assert.equal(fix?.detail.source === "prompt" && fix.detail.restoreVersion, 1);
  const restored = await restorePromptEdit(
    { projectId: PROJECT, proposalId: proposal.id, actor: BOB.id },
    { db, github: { app: null, link: async () => null }, afterChange: async () => {} },
  );
  assert.ok(restored.ok);
  const back = (await rows()).live;
  assert.equal(back?.text, PROMPT_TEXT);
  assert.equal(back?.version, 3);
});

test("a plain approval of a tested Catalog prompt edit is refused: it must say that it publishes", async () => {
  const { approve, rows } = await tested();
  const result = await approve(ALICE, { publish: false });
  assert.ok(!result.ok && result.error === "invalid");
  assert.match(result.message, /publish/);
  const after = await rows();
  assert.equal(after.request?.status, "open");
  assert.equal(after.card?.status, "open");
  assert.equal(after.live?.version, 1);
});

test("two reviewers at once, and a retry, publish one version: the retry answers the same version", async () => {
  const { approve, rows, shipments } = await tested();
  const results = await Promise.all([approve(ALICE), approve(BOB)]);
  const won = results.filter((result) => result.ok);
  assert.equal(won.length, 1);
  const lost = results.find((result) => !result.ok);
  assert.ok(lost && !lost.ok && lost.error === "conflict");
  assert.match(lost.message, /Already decided by (Alice|Bob).*Published as v2/);
  const winner = won[0]?.ok && won[0].request.decidedBy === ALICE.id ? ALICE : BOB;
  const retry = await approve(winner);
  assert.ok(retry.ok);
  assert.equal(retry.published?.version, 2);
  const after = await rows();
  assert.equal(after.live?.version, 2);
  assert.equal(shipments.length, 1);
});

test("a live prompt that moved since the test refuses as stale and publishes nothing", async () => {
  const { approve, rows, db, proposal, shipments } = await tested();
  await updatePrompt(PROJECT, String(proposal.promptId), undefined, { text: "By hand." }, db);
  const result = await approve(ALICE);
  assert.ok(!result.ok && result.error === "stale");
  const after = await rows();
  assert.equal(after.request?.status, "open");
  assert.equal(after.card?.status, "open");
  assert.equal(after.live?.text, "By hand.");
  assert.equal(after.proposal?.status, "ready");
  assert.deepEqual(shipments, []);
});

test("a candidate edited since its test refuses as stale and publishes nothing", async () => {
  const { approve, rows, client, proposal } = await tested();
  await client.query("update prompt_versions set text = 'Edited after the test.' where id = $1", [
    proposal.candidateId,
  ]);
  const result = await approve(ALICE);
  assert.ok(!result.ok && result.error === "stale", !result.ok ? result.message : "ok");
  const after = await rows();
  assert.equal(after.request?.status, "open");
  assert.equal(after.card?.status, "open");
  assert.equal(after.live?.version, 1);
});

test("a publish that fails part way rolls back: no version, no resolved request or card, it can be tried again", async () => {
  const { approve, rows, shipments } = await tested();
  await assert.rejects(approve(ALICE, { failShipment: true }), /shipment store is down/);
  const after = await rows();
  assert.equal(after.live?.version, 1);
  assert.equal(after.live?.text, PROMPT_TEXT);
  assert.equal(after.proposal?.status, "ready");
  assert.equal(after.request?.status, "open");
  assert.equal(after.card?.status, "open");
  const again = await approve(ALICE);
  assert.ok(again.ok);
  assert.equal(again.published?.version, 2);
  assert.equal(shipments.length, 1);
});

test("a card's Approve & publish publishes in the accepting member's name; a failed one gets a new card", async () => {
  const { client, request, store, decideDeps, reconcile, rows, proposal } = await tested();
  const byCard = async () => {
    const accepted = await store.resolve(PROJECT, request.card_id, {
      type: "accept",
      by: ALICE.id,
      name: ALICE.name,
      via: "slack",
      at: new Date(),
    });
    assert.ok(accepted.ok);
    const result = await decideFixRequest(
      {
        projectId: PROJECT,
        requestId: request.id,
        outcome: "approved",
        publish: true,
        actor: { id: "project-agent", name: null, projectAgent: true },
        via: "mcp",
      },
      decideDeps(),
    );
    await store.finishApply(
      request.card_id,
      result.ok
        ? { ok: true, result: { published: result.published } }
        : { ok: false, failure: result.message },
    );
    return result;
  };
  // The candidate moved after its test: the card fails, nothing is published, the request stays.
  await client.query("update prompt_versions set text = 'Edited.' where id = $1", [
    proposal.candidateId,
  ]);
  const failed = await byCard();
  assert.ok(!failed.ok && failed.error === "stale");
  assert.equal((await rows()).card?.status, "failed");
  assert.equal((await rows()).request?.status, "open");
  assert.equal((await rows()).live?.version, 1);
  // The request is still actionable: the next reconcile gives it a new open card.
  await reconcile();
  const [fresh] = (
    await client.query<{ card_id: string; status: string }>(
      "select r.card_id, c.status from fix_requests r join agent_cards c on c.id = r.card_id where r.id = $1",
      [request.id],
    )
  ).rows;
  assert.notEqual(fresh?.card_id, request.card_id);
  assert.equal(fresh?.status, "open");
});

test("an approval from before Approve & publish is not left dangling: a new Approve & publish request opens", async () => {
  const { client, request, reconcile, rows } = await tested();
  // The old flow: the request was approved, and its publish was a second step.
  await client.query(
    "update fix_requests set status = 'resolved', outcome = 'approved', decided_by = 'user-alice', decided_at = now() where id = $1",
    [request.id],
  );
  await client.query(
    "update agent_cards set status = 'resolved', outcome = 'accepted' where id = $1",
    [request.card_id],
  );
  await reconcile();
  const open = (
    await client.query<{ id: string; card_id: string; question: string }>(
      "select id, card_id, question from fix_requests where status = 'open'",
    )
  ).rows;
  assert.equal(open.length, 1);
  assert.notEqual(open[0]?.id, request.id);
  assert.match(String(open[0]?.question), /Approve & publish/);
  assert.equal((await rows()).live?.version, 1);
});

test("an open card from before Approve & publish is refused as out of date, and gets a new card", async () => {
  const { client, request, store, decideDeps, reconcile, rows } = await tested();
  await client.query(
    `update agent_cards set action = jsonb_set(action, '{params}', (action->'params') - 'publish') where id = $1`,
    [request.card_id],
  );
  const accepted = await store.resolve(PROJECT, request.card_id, {
    type: "accept",
    by: ALICE.id,
    name: ALICE.name,
    via: "ui",
    at: new Date(),
  });
  assert.ok(accepted.ok);
  const result = await decideFixRequest(
    {
      projectId: PROJECT,
      requestId: request.id,
      outcome: "approved",
      actor: { id: "project-agent", name: null, projectAgent: true },
      via: "mcp",
    },
    decideDeps(),
  );
  assert.ok(!result.ok && result.error === "stale");
  assert.doesNotMatch(result.message, /publish: true/);
  await store.finishApply(request.card_id, { ok: false, failure: result.message });
  assert.equal((await rows()).live?.version, 1);
  await reconcile();
  const [fresh] = (
    await client.query<{ card_id: string; params: Record<string, unknown> }>(
      "select r.card_id, c.action->'params' as params from fix_requests r join agent_cards c on c.id = r.card_id where r.id = $1",
      [request.id],
    )
  ).rows;
  assert.notEqual(fresh?.card_id, request.card_id);
  assert.equal(fresh?.params.publish, true);
});

test("a fix that cannot be read refuses Approve & publish: nothing goes live unchecked", async () => {
  const { request, decideDeps, rows } = await tested();
  const result = await decideFixRequest(
    {
      projectId: PROJECT,
      requestId: request.id,
      outcome: "approved",
      publish: true,
      actor: ALICE,
      via: "mcp",
    },
    { ...decideDeps(), currentKey: async () => null },
  );
  assert.ok(!result.ok);
  const after = await rows();
  assert.equal(after.live?.version, 1);
  assert.equal(after.request?.status, "open");
});

test("a rejection publishes nothing", async () => {
  const { rows, request, decideDeps } = await tested();
  const result = await decideFixRequest(
    { projectId: PROJECT, requestId: request.id, outcome: "rejected", actor: ALICE, via: "mcp" },
    decideDeps(),
  );
  assert.ok(result.ok);
  assert.equal(result.published, undefined);
  assert.equal((await rows()).live?.version, 1);
});
