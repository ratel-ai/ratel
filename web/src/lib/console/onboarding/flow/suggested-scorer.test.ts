import assert from "node:assert/strict";
import { test } from "node:test";
import { parseScorerDraft } from "@/lib/views/scorers/config";
import { suggestedScorer } from "./suggested-scorer";

test("runs that a model can read get a judge, on a share of them; the others a check on each", () => {
  const judge = suggestedScorer(true).draft;
  assert.ok(judge.kind === "judge" && judge.sampleRate < 100);
  const check = suggestedScorer(false).draft;
  assert.ok(check.kind === "check" && check.sampleRate === 100);
});

test("each one is a draft that the scorers action accepts as it is", () => {
  for (const { name, draft } of [suggestedScorer(true), suggestedScorer(false)]) {
    const parsed = parseScorerDraft(draft);
    assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
    assert.deepEqual(parsed.draft, draft);
    assert.equal(draft.name, name);
  }
});
