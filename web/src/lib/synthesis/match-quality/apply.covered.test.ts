import assert from "node:assert/strict";
import { test } from "node:test";
import type { MatchQualityProposalRow } from "@/lib/synthesis/match-quality/schema";
import { type ApplyDeps, applyProposal, applyProposals, revertProposal } from "./apply";

/** Nightly lane: cases of `apply.test.ts` that `apply.integration.test.ts` covers. */

const NOW = new Date("2026-09-14T12:00:00Z");
const PROJECT = "22222222-2222-4222-8222-222222222222";

function proposalRow(overrides: Partial<MatchQualityProposalRow> = {}): MatchQualityProposalRow {
  return {
    id: "p1",
    runId: "r1",
    projectId: PROJECT,
    entryId: "refund_payment",
    entryName: "refund_payment",
    status: "pending",
    currentSearchable: "Reverses a ledger entry.",
    currentSource: "runtime",
    proposedSearchable: "Refunds a payment. Use when the customer asks for money back.",
    rationale: "because",
    evidence: {},
    preview: {},
    backtest: null,
    appliedAt: null,
    appliedBy: null,
    revertedAt: null,
    previousOverride: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  } as MatchQualityProposalRow;
}

/** A tiny in-memory catalog + proposal store that honours the CAS semantics. */
function harness(
  options: {
    overrides?: Record<string, string | null>;
    proposals?: MatchQualityProposalRow[];
  } = {},
) {
  const catalog = new Map<string, string | null>(
    Object.entries(options.overrides ?? { refund_payment: null }),
  );
  const proposals = new Map(
    (options.proposals ?? [proposalRow()]).map((row) => [row.id, { ...row }]),
  );
  const writes: Array<{ entryId: string; value: string | null }> = [];

  const deps: ApplyDeps = {
    now: () => NOW,
    logError: () => {},
    getProposal: async (_projectId, proposalId) => proposals.get(proposalId) ?? null,
    swapOverride: async (_projectId, entryId, value) => {
      if (!catalog.has(entryId)) return undefined;
      const previous = catalog.get(entryId) ?? null;
      catalog.set(entryId, value);
      writes.push({ entryId, value });
      return { previous };
    },
    transitionProposal: async (proposalId, from, to, extra) => {
      const row = proposals.get(proposalId);
      if (!row || row.status !== from) return false;
      proposals.set(proposalId, {
        ...row,
        status: to,
        ...(extra ?? {}),
      } as MatchQualityProposalRow);
      return true;
    },
  };
  return { catalog, proposals, writes, deps };
}

test("applying writes the proposed text through the shared override path", async () => {
  const h = harness();
  const outcome = await applyProposal(PROJECT, "p1", "user_1", h.deps);
  assert.deepEqual(outcome, { ok: true, status: "applied" });
  assert.equal(
    h.catalog.get("refund_payment"),
    "Refunds a payment. Use when the customer asks for money back.",
  );
  assert.equal(h.proposals.get("p1")?.status, "applied");
  assert.equal(h.proposals.get("p1")?.appliedBy, "user_1");
});

test("reverting restores an operator's earlier text rather than clearing it", async () => {
  const h = harness({ overrides: { refund_payment: "hand written by an operator" } });
  await applyProposal(PROJECT, "p1", "user_1", h.deps);
  assert.equal(h.proposals.get("p1")?.previousOverride, "hand written by an operator");

  const reverted = await revertProposal(PROJECT, "p1", h.deps);
  assert.deepEqual(reverted, { ok: true, status: "reverted" });
  assert.equal(h.catalog.get("refund_payment"), "hand written by an operator");
});

test("reverting an entry that had no override restores it to none, not to empty text", async () => {
  const h = harness({ overrides: { refund_payment: null } });
  await applyProposal(PROJECT, "p1", "user_1", h.deps);
  await revertProposal(PROJECT, "p1", h.deps);
  assert.equal(h.catalog.get("refund_payment"), null);
});

test("an entry removed by a re-sync fails cleanly and leaves the proposal pending", async () => {
  const h = harness({ overrides: {} });
  const outcome = await applyProposal(PROJECT, "p1", "user_1", h.deps);
  assert.deepEqual(outcome, { ok: false, reason: "entry_gone" });
  assert.equal(h.proposals.get("p1")?.status, "pending");
});

test("an entry that disappears mid-apply puts the proposal back rather than claiming success", async () => {
  const h = harness();
  const deps: ApplyDeps = { ...h.deps, swapOverride: async () => undefined };
  const outcome = await applyProposal(PROJECT, "p1", "user_1", deps);
  assert.deepEqual(outcome, { ok: false, reason: "entry_gone" });
  assert.equal(h.proposals.get("p1")?.status, "pending");
});

test("apply-all keeps the good edits and reports only the ones that failed", async () => {
  const h = harness({
    overrides: { refund_payment: null, list_invoices: null },
    proposals: [
      proposalRow({ id: "p1", entryId: "refund_payment" }),
      proposalRow({ id: "p2", entryId: "gone_away" }),
      proposalRow({ id: "p3", entryId: "list_invoices", proposedSearchable: "Lists invoices." }),
    ],
  });
  const outcome = await applyProposals(PROJECT, ["p1", "p2", "p3"], "user_1", h.deps);
  assert.deepEqual(outcome.applied, ["p1", "p3"]);
  assert.deepEqual(outcome.failed, [{ proposalId: "p2", reason: "entry_gone" }]);
  assert.equal(h.catalog.get("list_invoices"), "Lists invoices.");
});
