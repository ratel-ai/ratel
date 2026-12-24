import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { getPrompt, listPromptVersions, updatePrompt } from "@/lib/catalog/agent-config/queries";
import { type ProposeDeps, proposePromptEdits } from "./draft";
import { promptEditProposals } from "./schema";
import {
  CODE_AGENT,
  type Db,
  failedRuns,
  fixedModel,
  GOOD_REPLY,
  PROJECT,
  PROMPT_TEXT,
  setupPromptEdits,
} from "./test-support";

const NOW = new Date("2026-12-11T00:00:00Z");

function deps(db: Db, overrides: Partial<ProposeDeps> = {}): ProposeDeps {
  return {
    db,
    runs: { failedRuns: async () => failedRuns(4) },
    model: fixedModel(GOOD_REPLY),
    now: () => NOW,
    dailyBudgetUsd: 10,
    actor: "ratel",
    ...overrides,
  };
}

test("failed runs on one prompt version become one candidate; the live prompt does not change", async () => {
  const { db, promptId } = await setupPromptEdits();
  const report = await proposePromptEdits(PROJECT, deps(db));
  assert.equal(report.drafted, 1);
  const [row] = await db.select().from(promptEditProposals);
  assert.ok(row);
  assert.equal(row.status, "ready");
  assert.equal(row.target, "catalog");
  assert.equal(row.baseVersion, "1");
  assert.equal(row.baseText, PROMPT_TEXT);
  assert.equal(
    row.candidateText,
    "You help customers with their orders.\nBe brief.\nNever issue a refund twice for one order.",
  );
  assert.equal(row.versionSource, "live_at_time");
  assert.deepEqual((row.evidence as { traceIds: string[] }).traceIds.length, 4);
  assert.equal((row.evidence as { failedRuns: number }).failedRuns, 4);
  // The candidate is a history row with no version: never served.
  const versions = await listPromptVersions(PROJECT, promptId, db);
  const candidate = versions.find((entry) => entry.id === row.candidateId);
  assert.equal(candidate?.version, null);
  assert.equal(candidate?.baseVersion, 1);
  assert.equal((await getPrompt(PROJECT, promptId, db))?.text, PROMPT_TEXT);

  // Run again: the same prompt and pattern keep their proposal, and no model is called.
  const model = fixedModel(GOOD_REPLY);
  const again = await proposePromptEdits(PROJECT, deps(db, { model }));
  assert.equal(again.drafted, 0);
  assert.equal(model.calls, 0);
  assert.equal((await db.select().from(promptEditProposals)).length, 1);
});

test("without a model nothing is drafted; too few runs draft nothing", async () => {
  const { db } = await setupPromptEdits();
  const none = await proposePromptEdits(PROJECT, deps(db, { model: null }));
  assert.equal(none.status, "no_model");
  const few = await proposePromptEdits(
    PROJECT,
    deps(db, { runs: { failedRuns: async () => failedRuns(2) } }),
  );
  assert.equal(few.drafted, 0);
  assert.equal((await db.select().from(promptEditProposals)).length, 0);
});

test("runs on a version that is no longer live are not drafted on", async () => {
  const { db, promptId } = await setupPromptEdits();
  await updatePrompt(PROJECT, promptId, undefined, { text: "Fixed by hand." }, db);
  const report = await proposePromptEdits(PROJECT, deps(db));
  assert.equal(report.drafted, 0);
  assert.equal(report.stale, 1);
});

test("a code agent's prompt gets a candidate text with no Catalog version", async () => {
  const { db } = await setupPromptEdits();
  const model = fixedModel({
    rationale: "It charges twice.",
    edits: [
      { find: "Never charge twice.", replace: "Never charge twice. Check past charges first." },
    ],
  });
  await proposePromptEdits(
    PROJECT,
    deps(db, { model, runs: { failedRuns: async () => failedRuns(3, { agentKey: "billing" }) } }),
  );
  const [row] = await db.select().from(promptEditProposals);
  assert.equal(row?.target, "code");
  assert.equal(row?.codeAgentId, CODE_AGENT);
  assert.equal(row?.baseVersion, "abc1234def");
  assert.equal(row?.candidateId, null);
  assert.equal(
    row?.candidateText,
    "You bill customers.\nNever charge twice. Check past charges first.",
  );
});

test("a spent daily budget refuses the draft and calls no model", async () => {
  const { db } = await setupPromptEdits();
  const model = fixedModel(GOOD_REPLY);
  const report = await proposePromptEdits(PROJECT, deps(db, { model, dailyBudgetUsd: 0 }));
  assert.equal(report.budgetRefused, 1);
  assert.equal(model.calls, 0);
  const [row] = await db.select().from(promptEditProposals);
  assert.equal(row?.status, "budget_refused");
});

test("a draft whose change cannot be applied fails, and a later run drafts it again", async () => {
  const { db } = await setupPromptEdits();
  await proposePromptEdits(
    PROJECT,
    deps(db, { model: fixedModel({ rationale: "x", edits: [{ find: "absent", replace: "y" }] }) }),
  );
  const [failed] = await db.select().from(promptEditProposals);
  assert.equal(failed?.status, "failed");
  assert.match(failed?.summary ?? "", /not in the prompt/);
  // A redraft of the prompt replaces the failed one.
  const report = await proposePromptEdits(PROJECT, deps(db, { redraft: true }));
  assert.equal(report.drafted, 1);
  const rows = await db.select().from(promptEditProposals);
  assert.deepEqual(rows.map((row) => row.status).sort(), ["ready", "superseded"]);
  const [old] = await db
    .select()
    .from(promptEditProposals)
    .where(eq(promptEditProposals.id, failed!.id));
  assert.equal(old?.status, "superseded");
});
