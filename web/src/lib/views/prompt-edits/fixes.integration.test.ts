import assert from "node:assert/strict";
import { test } from "node:test";
import { updatePrompt } from "@/lib/catalog/agent-config/queries";
import { proposePromptEdits } from "./draft";
import { loadPromptEditFixes, promptFixFacts } from "./fixes";
import { promptEditProposals } from "./schema";
import { updateProposal } from "./store";
import { failedRuns, fixedModel, GOOD_REPLY, PROJECT, setupPromptEdits } from "./test-support";

const NOW = new Date("2026-12-11T00:00:00Z");

async function drafted() {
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
  return { ...setup, proposal: row! };
}

test("a ready proposal is the fix prompt:<id>, with its exact versions, its diff text and its runs", async () => {
  const { db, proposal, promptId } = await drafted();
  const [fix] = await loadPromptEditFixes(PROJECT, NOW, db);
  assert.ok(fix);
  assert.equal(fix.id, `prompt:${proposal.id}`);
  assert.equal(fix.kind, "prompt-edit");
  assert.equal(fix.group, "prompts");
  assert.equal(fix.source, "prompt");
  assert.equal(fix.title, "Edit the prompt support-agent");
  assert.ok(fix.detail.source === "prompt");
  const detail = fix.detail;
  assert.equal(detail.baseLabel, "v1");
  assert.equal(detail.liveVersion, 1);
  assert.equal(detail.candidateLabel, "candidate on v1");
  assert.equal(detail.promptId, promptId);
  assert.equal(detail.baseMoved, false);
  assert.equal(detail.evidence.failedRuns, 4);
  assert.equal(detail.evidence.traces[0]?.href, `/project/${PROJECT}/traces/trace-3`);
  assert.equal(detail.evidence.versionSource, "live_at_time");
  assert.equal(fix.actions.copy?.text, proposal.candidateText);
});

test("the live prompt moving past the base marks the fix and changes its key", async () => {
  const { db, promptId, proposal } = await drafted();
  const before = (await promptFixFacts(PROJECT, NOW, db)).get(`prompt:${proposal.id}`);
  assert.equal(before?.baseMoved, false);
  await updatePrompt(PROJECT, promptId, undefined, { text: "Edited by hand." }, db);
  const after = (await promptFixFacts(PROJECT, NOW, db)).get(`prompt:${proposal.id}`);
  assert.equal(after?.baseMoved, true);
  assert.notEqual(after?.versionKey, before?.versionKey);
  const [fix] = await loadPromptEditFixes(PROJECT, NOW, db);
  assert.equal(fix?.detail.source === "prompt" && fix.detail.baseMoved, true);
});

test("an edit of the candidate changes the key", async () => {
  const { db, proposal } = await drafted();
  const before = (await promptFixFacts(PROJECT, NOW, db)).get(`prompt:${proposal.id}`);
  await updateProposal(proposal.id, { candidateText: `${proposal.candidateText} More.` }, db);
  const after = (await promptFixFacts(PROJECT, NOW, db)).get(`prompt:${proposal.id}`);
  assert.notEqual(after?.versionKey, before?.versionKey);
});

test("a proposal still drafting, or with no change, is not a fix yet", async () => {
  const { db, proposal } = await drafted();
  await updateProposal(proposal.id, { status: "drafting" }, db);
  assert.deepEqual(await loadPromptEditFixes(PROJECT, NOW, db), []);
});
