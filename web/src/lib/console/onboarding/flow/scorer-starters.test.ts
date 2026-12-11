import assert from "node:assert/strict";
import { test } from "node:test";
import { parseScorerDraft } from "@/lib/views/scorers/config";
import { customDraft, SCORER_STARTERS, starterDraft } from "./scorer-starters";

test("each ready-made scorer is a draft the scorers action accepts as it is", () => {
  assert.ok(SCORER_STARTERS.length > 0);
  for (const starter of SCORER_STARTERS) {
    const parsed = parseScorerDraft(starterDraft(starter));
    assert.ok(parsed.ok, `${starter.id}: ${parsed.ok ? "" : parsed.error}`);
    assert.deepEqual(parsed.draft, starterDraft(starter));
  }
});

test("a ready-made scorer takes every trace, and a judge only a share of them", () => {
  for (const starter of SCORER_STARTERS) {
    const draft = starterDraft(starter);
    assert.equal(draft.tasks, null);
    assert.deepEqual(draft.filter, {});
    assert.ok(draft.kind === "judge" ? draft.sampleRate < 100 : draft.sampleRate === 100);
  }
});

test("a scorer written in the step is a judge of its criteria, named after them, that the action accepts", () => {
  const criteria = `The agent confirms the order number with the customer before it issues any refund at all.
It never promises a delivery date.`;
  const draft = customDraft(criteria);
  assert.ok(draft);
  assert.equal(draft.kind, "judge");
  assert.deepEqual(draft.config, { prompt: criteria, output: "boolean" });
  assert.ok(draft.name.length <= 60 && draft.name.endsWith("…"));
  assert.ok(draft.name.startsWith("The agent confirms the order number"));
  const parsed = parseScorerDraft(draft);
  assert.ok(parsed.ok);
  assert.equal(customDraft("  Short one ")?.name, "Short one");
  // Cut at a word, never inside one.
  assert.equal(
    customDraft("The agent confirms the order number before it refunds anything.")?.name,
    "The agent confirms the order number before it refunds…",
  );
  assert.equal(customDraft("   "), null);
});
