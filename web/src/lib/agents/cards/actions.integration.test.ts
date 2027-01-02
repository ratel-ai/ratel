import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { type AuditStore, createDrizzleAuditStore } from "@/lib/agents/audit/store";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  type ApplyResult,
  actOnAgentCard,
  type CardActionDeps,
  changeAgentCardSettings,
  listAgentCards,
  readAgentCard,
} from "./actions";
import { cardDto } from "./dto";
import { agentCardEvidence, type CardEvidenceReads } from "./evidence";
import { CARD_CHANGED, type CardStore, createDrizzleCardStore, type FindingInput } from "./store";
import type { Card } from "./types";

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const THREAD = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-11-30T10:00:00Z");

let client: PGlite;
let store: CardStore;
let audit: AuditStore;
let thread: Array<{ cardId: string; text: string }>;
let applied: Card[];

const limits = { dailyCap: 50, minSeverity: "low" as const, dayStart: new Date(0) };

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
    insert into agent_threads (id, project_id, organization_id, title) values ('${THREAD}', '${PROJECT}', '${ORG}', 'Scorers');
  `);
  const db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  store = createDrizzleCardStore(db);
  audit = createDrizzleAuditStore(db);
});

beforeEach(async () => {
  await client.exec(
    "delete from agent_cards; delete from agent_audit_entries; delete from agent_user_settings",
  );
  thread = [];
  applied = [];
});

after(async () => {
  await client.close();
});

function deps(
  user: "ana" | "ben",
  options: {
    now?: Date;
    apply?: (card: Card) => Promise<ApplyResult>;
    surface?: "ui" | "mcp";
  } = {},
): CardActionDeps {
  return {
    getSession: async () => ({
      user: { id: user, externalId: user, name: user === "ana" ? "Ana" : "Ben" },
    }),
    findProjectScope: async (projectId) =>
      projectId === PROJECT ? { project: { id: PROJECT }, organization: { id: ORG } } : null,
    isRestricted: async () => false,
    store,
    audit,
    checkApprover: async () => null,
    applyOperation:
      options.apply ??
      (async (card) => {
        applied.push(card);
        return { ok: true, data: { id: "scorer-1", name: "refunds" } };
      }),
    postToThread: async (card, text) => {
      thread.push({ cardId: card.id, text });
    },
    surface: options.surface ?? "ui",
    now: () => options.now ?? NOW,
  };
}

async function card(over: Partial<FindingInput> = {}): Promise<Card> {
  const result = await store.recordFinding(
    {
      projectId: PROJECT,
      organizationId: ORG,
      threadId: THREAD,
      runJobId: null,
      kind: "proposal",
      severity: "medium",
      title: "Add a refunds scorer",
      summary: "Refund answers are not scored.",
      evidence: [],
      action: { operationId: "change_scorer", params: { name: "refunds" } },
      ...over,
    },
    limits,
  );
  assert.ok(result.outcome === "created");
  return result.card;
}

const act = (user: "ana" | "ben", cardId: string, input: Record<string, unknown>, options = {}) =>
  actOnAgentCard({ projectId: PROJECT, cardId, ...input }, deps(user, options));

const listed = async (user: "ana" | "ben", options = {}) => {
  const result = await listAgentCards({ projectId: PROJECT }, deps(user, options));
  assert.ok(result.ok);
  return result.cards;
};

test("accept runs the operation as the Project Agent, resolves the card and audits the approver and surface", async () => {
  const proposal = await card();
  const result = await act("ana", proposal.id, { action: "accept" }, { surface: "mcp" });
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.card.status, "resolved");
  assert.equal(result.card.outcome, "accepted");
  assert.equal(result.card.resolvedByName, "Ana");
  assert.equal(result.card.resolvedVia, "mcp");
  assert.deepEqual(result.card.result, { id: "scorer-1", name: "refunds" });
  assert.equal(applied.length, 1);
  assert.equal(applied[0]?.status, "applying", "the operation runs while the card is applying");

  const [entry] = await audit.listForCard(proposal.id);
  assert.equal(entry?.approverId, "ana");
  assert.equal(entry?.approverName, "Ana");
  assert.equal(entry?.surface, "mcp");
  assert.equal(entry?.consent, "proposal");
  assert.equal(entry?.agent, "project");
  assert.equal(entry?.operationId, "change_scorer");
  assert.deepEqual(entry?.before, { status: "open" });
  assert.deepEqual(entry?.after, {
    status: "resolved",
    result: { id: "scorer-1", name: "refunds" },
  });
  assert.match(
    thread[0]?.text ?? "",
    /Ana accepted this card\. change_scorer ran as the Project Agent/,
  );
});

test("accept with what the member read: a card rewritten since is refused and stays open", async () => {
  const proposal = await card({ dedupeKey: "read" });
  const read = await readAgentCard({ projectId: PROJECT, cardId: proposal.id }, deps("ana"));
  assert.ok(read.ok);
  const seen = cardDto(read.card).seen;
  await store.recordFinding(
    {
      projectId: PROJECT,
      organizationId: ORG,
      threadId: THREAD,
      runJobId: null,
      kind: "proposal",
      severity: "medium",
      title: "Add a refunds scorer",
      summary: "Rewritten meanwhile.",
      evidence: [],
      action: { operationId: "change_scorer", params: { name: "refunds" } },
      dedupeKey: "read",
    },
    limits,
  );
  const stale = await act("ana", proposal.id, { action: "accept", seen });
  assert.equal(!stale.ok && stale.error, CARD_CHANGED);
  assert.equal(applied.length, 0);

  const again = await readAgentCard({ projectId: PROJECT, cardId: proposal.id }, deps("ana"));
  assert.ok(again.ok);
  const fresh = await act("ana", proposal.id, { action: "accept", seen: cardDto(again.card).seen });
  assert.ok(fresh.ok, JSON.stringify(fresh));
  assert.equal(applied.length, 1);
});

test("a failed operation fails the card, explains it in the thread and brings it back to the approver", async () => {
  const proposal = await card();
  const result = await act(
    "ana",
    proposal.id,
    { action: "accept" },
    {
      apply: async () => ({ ok: false, message: "The scorer name is taken." }),
    },
  );
  assert.ok(result.ok);
  assert.equal(result.card.status, "failed");
  assert.equal(result.card.failure, "The scorer name is taken.");
  assert.match(thread[0]?.text ?? "", /failed: The scorer name is taken\./);
  const [entry] = await audit.listForCard(proposal.id);
  assert.equal(entry?.outcome, "failed");
  assert.equal(entry?.error, "The scorer name is taken.");
  assert.deepEqual(
    (await listed("ana")).map((c) => c.id),
    [proposal.id],
  );
});

test("two accepts at the same time: one wins, the other gets 'already resolved by' the winner", async () => {
  const proposal = await card();
  const results = await Promise.all([
    act("ana", proposal.id, { action: "accept" }),
    act("ben", proposal.id, { action: "accept" }),
  ]);
  const wins = results.filter((r) => r.ok);
  const losses = results.filter((r) => !r.ok);
  assert.equal(wins.length, 1);
  assert.equal(applied.length, 1, "the operation runs once");
  assert.equal(losses.length, 1);
  const loss = losses[0];
  assert.ok(loss && !loss.ok);
  assert.match(
    loss.error,
    /^Already resolved by (Ana|Ben): accepted in the console at 2026-11-30T10:00:00.000Z\.$/,
  );
  assert.equal((await audit.listForCard(proposal.id)).length, 1);
});

test("reject stores the feedback, and a second member sees who resolved it, how and when, and acks it", async () => {
  const proposal = await card();
  const rejected = await act("ana", proposal.id, {
    action: "reject",
    feedback: "We score refunds by hand.",
  });
  assert.ok(rejected.ok);
  assert.equal(rejected.card.outcome, "rejected");
  assert.equal(rejected.card.feedback, "We score refunds by hand.");
  assert.equal(applied.length, 0);
  assert.match(thread[0]?.text ?? "", /Ana rejected this card: We score refunds by hand\./);

  assert.deepEqual(await listed("ana"), [], "the resolver's list drops it");
  const [seen] = await listed("ben");
  assert.equal(seen?.resolvedByName, "Ana");
  assert.equal(seen?.outcome, "rejected");
  assert.equal(seen?.resolvedVia, "ui");
  assert.deepEqual(seen?.resolvedAt, NOW);
  assert.deepEqual(seen?.actions, ["ack", "skip", "defer"]);

  const acked = await act("ben", proposal.id, { action: "ack" });
  assert.ok(acked.ok);
  assert.equal(acked.card.myState?.status, "acked");
  assert.deepEqual(await listed("ben"), []);
});

test("a fix's hand-off card cannot be rejected: it stays open for all, and a skip hides it for one", async () => {
  const handoff = await card({
    action: {
      operationId: "decide_fix_request",
      params: { requestId: "r1", outcome: "handed_off" },
    },
  });
  const rejected = await act("ana", handoff.id, { action: "reject" });
  assert.ok(!rejected.ok);
  assert.match(rejected.error, /nothing to reject/);
  assert.equal((await store.getCard(PROJECT, handoff.id))?.status, "open");
  const skipped = await act("ana", handoff.id, { action: "skip" });
  assert.ok(skipped.ok);
  assert.deepEqual(await listed("ana"), []);
  assert.equal((await listed("ben"))[0]?.status, "open");
});

test("accepting a fix's hand-off card says in its thread that it was handed off, not that it ran", async () => {
  const handoff = await card({
    action: {
      operationId: "decide_fix_request",
      params: { requestId: "r1", outcome: "handed_off" },
    },
  });
  const accepted = await act("ana", handoff.id, { action: "accept" });
  assert.ok(accepted.ok, JSON.stringify(accepted));
  const line = thread.find((entry) => entry.cardId === handoff.id)?.text ?? "";
  assert.match(line, /Ana handed the fix off to their coding agent\./);
  assert.doesNotMatch(line, /accepted this card|ran as the Project Agent/);

  const failing = await card({
    dedupeKey: "handoff-fails",
    action: {
      operationId: "decide_fix_request",
      params: { requestId: "r2", outcome: "handed_off" },
    },
  });
  await act(
    "ana",
    failing.id,
    { action: "accept" },
    {
      apply: async () => ({ ok: false, message: "The fix changed." }),
    },
  );
  const failed = thread.find((entry) => entry.cardId === failing.id)?.text ?? "";
  assert.match(
    failed,
    /Ana tried to hand the fix off to their coding agent, but it failed: The fix changed\./,
  );
  assert.doesNotMatch(failed, /accepted this card/);
});

test("acking a notification resolves it for all; others still see who acked it", async () => {
  const note = await card({ kind: "notification", action: undefined });
  const acked = await act("ana", note.id, { action: "ack" });
  assert.ok(acked.ok);
  assert.equal(acked.card.status, "acknowledged");
  const [seen] = await listed("ben");
  assert.equal(seen?.resolvedByName, "Ana");
  assert.ok((await act("ben", note.id, { action: "ack" })).ok);
});

test("skip and defer change only that member's list; a deferred card returns at its time", async () => {
  const skipped = await card({ title: "Skip me" });
  const deferred = await card({ title: "Defer me" });
  assert.ok((await act("ana", skipped.id, { action: "skip" })).ok);
  const result = await act("ana", deferred.id, { action: "defer", defer: { preset: "1h" } });
  assert.ok(result.ok);
  assert.equal(result.card.myState?.status, "deferred");
  assert.deepEqual(result.card.myState?.deferredUntil, new Date("2026-11-30T11:00:00Z"));

  assert.deepEqual(await listed("ana"), []);
  assert.equal((await listed("ben")).length, 2);
  const later = await listed("ana", { now: new Date("2026-11-30T11:00:00Z") });
  assert.deepEqual(
    later.map((c) => c.id),
    [deferred.id],
  );
  const bad = await act("ana", deferred.id, { action: "defer", defer: { preset: "someday" } });
  assert.equal(!bad.ok && bad.error, "Pick when the card comes back.");
});

test("a member can hide the cards that others resolved; shown by default", async () => {
  const proposal = await card();
  await act("ana", proposal.id, { action: "reject" });
  assert.equal((await listed("ben")).length, 1);
  const changed = await changeAgentCardSettings(
    { projectId: PROJECT, showResolvedByOthers: false },
    deps("ben"),
  );
  assert.ok(changed.ok);
  assert.deepEqual(await listed("ben"), []);
  const result = await listAgentCards({ projectId: PROJECT }, deps("ben"));
  assert.equal(result.ok && result.settings.showResolvedByOthers, false);
});

test("the kind decides the action; reading a card shows the member's state", async () => {
  const proposal = await card();
  const ack = await act("ana", proposal.id, { action: "ack" });
  assert.equal(!ack.ok && ack.error, "A proposal is accepted or rejected, not acked.");
  const note = await card({ kind: "notification", action: undefined });
  const accept = await act("ana", note.id, { action: "accept" });
  assert.equal(!accept.ok && accept.error, "A notification cannot be accepted. Ack it.");
  await act("ana", proposal.id, { action: "skip" });
  const read = await readAgentCard({ projectId: PROJECT, cardId: proposal.id }, deps("ana"));
  assert.equal(read.ok && read.card.myState?.status, "skipped");
  const missing = await readAgentCard(
    { projectId: PROJECT, cardId: "99999999-9999-4999-8999-999999999999" },
    deps("ana"),
  );
  assert.equal(!missing.ok && missing.error, "This card does not exist.");
});

test("a private card is its member's alone: listed, read and acted on by them, missing for others", async () => {
  const shared = await card({ title: "Shared" });
  const mine = await card({ title: "Only Ana's", privateTo: "ana", dedupeKey: "private" });
  assert.equal(mine.privateTo, "ana");
  assert.equal(shared.privateTo, null, "a card is the project's by default");
  assert.deepEqual((await listed("ana")).map((c) => c.title).sort(), ["Only Ana's", "Shared"]);
  assert.deepEqual(
    (await listed("ben")).map((c) => c.title),
    ["Shared"],
  );
  const read = await readAgentCard({ projectId: PROJECT, cardId: mine.id }, deps("ben"));
  assert.equal(read.ok, false);
  const refused = await act("ben", mine.id, { action: "accept" });
  assert.equal(refused.ok, false);
  assert.equal(applied.length, 0);

  const accepted = await act("ana", mine.id, { action: "accept" });
  assert.ok(accepted.ok, JSON.stringify(accepted));
  assert.equal(accepted.card.status, "resolved");
  assert.equal(applied.length, 1, "it runs as the Project Agent");
  const [entry] = await audit.listForCard(mine.id);
  assert.equal(entry?.approverId, "ana");
  assert.equal(entry?.agent, "project");
});

test("a card's evidence is read only for a member who sees the card, in the project of that check", async () => {
  const visual = [{ type: "traces" as const, traceIds: ["t1", "t2"] }];
  const shared = await card({ kind: "notification", visual, action: undefined });
  const priv = await card({ kind: "notification", visual, action: undefined, privateTo: "ben" });
  const asked: string[] = [];
  const reads = {
    runs: async (projectId: string) => {
      asked.push(projectId);
      return [{ traceId: "t2" }, { traceId: "t1" }];
    },
  } as unknown as CardEvidenceReads;
  const evidence = (cardId: string, projectId = PROJECT) =>
    agentCardEvidence({ projectId, cardId }, deps("ana"), reads);

  assert.deepEqual(await evidence(shared.id), {
    ok: true,
    evidence: { kind: "runs", runs: [{ traceId: "t1" }, { traceId: "t2" }] },
  });
  assert.equal((await evidence(priv.id)).ok, false);
  assert.equal((await evidence(shared.id, ORG)).ok, false);
  assert.deepEqual(asked, [PROJECT]);
});
