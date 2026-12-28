import assert from "node:assert/strict";
import { test } from "node:test";
import { type ReconcileDeps, reconcileFixRequests } from "@/lib/agents/fix-requests/reconcile";
import { updatePrompt } from "@/lib/catalog/agent-config/queries";
import { proposePromptEdits } from "./draft";
import { loadPromptEditFixes } from "./fixes";
import { promptEditProposals } from "./schema";
import { updateProposal } from "./store";
import {
  type Db,
  failedRuns,
  fixedModel,
  GOOD_REPLY,
  PROJECT,
  setupPromptEdits,
} from "./test-support";

/**
 * A prompt edit's request is invalidated by its versions (RTL-2303): an edit of the candidate or a
 * new live version moves the fix's key, so the open request closes as obsolete.
 */

const NOW = new Date("2026-12-11T00:00:00Z");

/** Cards are left out here: a request without a card is still a request (`reconcile.ts`). */
function reconcileDeps(db: Db): ReconcileDeps {
  return {
    db,
    loadFixes: async () => ({ open: await loadPromptEditFixes(PROJECT, NOW, db), failed: [] }),
    cards: {
      post: async () => ({ ok: false }) as never,
      expire: async () => ({ ok: true }) as never,
    },
    now: () => new Date(),
  };
}

async function blockedProposal() {
  const setup = await setupPromptEdits();
  await proposePromptEdits(PROJECT, {
    db: setup.db,
    runs: { failedRuns: async () => failedRuns(4) },
    model: fixedModel(GOOD_REPLY),
    now: () => NOW,
    dailyBudgetUsd: 10,
    actor: "ratel",
  });
  const [row] = await setup.db.select().from(promptEditProposals);
  // A blocked fix asks a person for input: one open request.
  await updateProposal(
    row!.id,
    { status: "blocked", blockedReason: "Link the repository." },
    setup.db,
  );
  return { ...setup, proposal: row! };
}

async function requestRows(client: { query: <T>(q: string) => Promise<{ rows: T[] }> }) {
  return (
    await client.query<{ status: string; close_reason: string | null; fix_key: string }>(
      "select status, close_reason, fix_key from fix_requests order by created_at",
    )
  ).rows;
}

test("an edit of the candidate closes the open request as obsolete and opens one on the new key", async () => {
  const { db, client, proposal } = await blockedProposal();
  await reconcileFixRequests(PROJECT, reconcileDeps(db));
  const first = await requestRows(client);
  assert.deepEqual(
    first.map((row) => row.status),
    ["open"],
  );
  await updateProposal(proposal.id, { candidateText: `${proposal.candidateText} Edited.` }, db);
  await reconcileFixRequests(PROJECT, reconcileDeps(db));
  const after = await requestRows(client);
  assert.deepEqual(
    after.map((row) => [row.status, row.close_reason]),
    [
      ["closed", "obsolete"],
      ["open", null],
    ],
  );
  assert.notEqual(after[1]?.fix_key, after[0]?.fix_key);
});

test("a new live version closes the open request as obsolete", async () => {
  const { db, client, promptId } = await blockedProposal();
  await reconcileFixRequests(PROJECT, reconcileDeps(db));
  await updatePrompt(PROJECT, promptId, undefined, { text: "By hand." }, db);
  await reconcileFixRequests(PROJECT, reconcileDeps(db));
  const rows = await requestRows(client);
  assert.equal(rows[0]?.status, "closed");
  assert.equal(rows[0]?.close_reason, "obsolete");
});
