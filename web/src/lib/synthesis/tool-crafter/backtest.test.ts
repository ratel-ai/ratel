import assert from "node:assert/strict";
import { test } from "node:test";
import type { CorpusEntry } from "@/lib/readings/decisions/judge";
import type { ReplayCase } from "@/lib/synthesis/match-quality/replay";
import { backtestCraft } from "@/lib/synthesis/tool-crafter/backtest";
import type { CraftedProposalBody } from "@/lib/synthesis/tool-crafter/types";

const entry = (id: string, searchable: string): CorpusEntry => ({
  entryId: id,
  name: id,
  searchable,
  description: searchable,
  source: "runtime",
  matchesAgentDescription: true,
  tags: [],
});
const kase = (query: string, target: string): ReplayCase => ({
  queryKey: query,
  query,
  targetEntryId: target,
  source: "observed" as never,
  servedIds: null,
  baselineIds: null,
  occurredAt: new Date("2026-09-01T00:00:00Z"),
});
const rewrite = (id: string, searchable: string): CraftedProposalBody => ({
  kind: "rewrite_tool",
  sourceToolIds: [id],
  hidden: [],
  crafted: [
    {
      name: id,
      searchableDescription: searchable,
      description: searchable,
    } as CraftedProposalBody["crafted"][number],
  ],
  rationale: "Clearer searchable text.",
  details: "",
  expectedEffect: "",
  migrationNotes: "",
});

const CORPUS = [
  entry("refund_payment", "Issue a refund for a payment"),
  entry("cancel_order", "Cancel an order before it ships"),
  entry("track_shipment", "Track where a shipment is"),
  entry("update_address", "Change the delivery address of a customer"),
  entry("list_invoices", "List the invoices of an account"),
];
const CASES = [
  kase("give my money back", "refund_payment"),
  kase("refund the money for this payment", "refund_payment"),
  kase("cancel my order", "cancel_order"),
  kase("cancel the order before it ships", "cancel_order"),
  kase("where is my shipment", "track_shipment"),
];

test("rewrite replay: searches fixed for the tool, and none broken for another", () => {
  const result = backtestCraft(
    CORPUS,
    CASES,
    rewrite("refund_payment", "Refund a payment: give the money back to the customer"),
  );
  assert.equal(result.affectedN, 2);
  assert.ok((result.fixedN ?? 0) >= 1, "the search that missed it now finds it");
  assert.equal(result.brokenOtherN, 0);
});

test("rewrite replay: a rewrite that pulls another tool's searches counts them as broken for another tool", () => {
  const result = backtestCraft(
    CORPUS,
    CASES,
    rewrite(
      "refund_payment",
      "Refund a payment, cancel my order, cancel the order, cancel an order before it ships",
    ),
  );
  assert.ok((result.brokenOtherN ?? 0) >= 1, "cancel_order's searches now rank the rewrite first");
  assert.ok((result.brokenN ?? 0) >= (result.brokenOtherN ?? 0));
  // The delta still reads only the rewritten tool's searches.
  assert.equal(result.affectedN, 2);
});
