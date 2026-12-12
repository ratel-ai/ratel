import assert from "node:assert/strict";
import { test } from "node:test";
import { parseScorerDraft } from "@/lib/views/scorers/config";
import { loadScorerFacts } from "./scorer-facts";
import {
  customDraft,
  SCORER_STARTERS,
  type ScorerStarter,
  scorerStarters,
  starterDraft,
} from "./scorer-starters";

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

const ids = (facts: Parameters<typeof scorerStarters>[0]) => scorerStarters(facts).map((s) => s.id);

test("the judge that reads the request and the answer is proposed only when the traces carry them", () => {
  assert.deepEqual(ids({ content: true, p95Ms: null }), ["answers", "no-errors", "fast"]);
  assert.deepEqual(ids({ content: false, p95Ms: null }), ["no-errors", "fast"]);
});

test("the speed scorer's line is about twice the project's p95 on a base, else 30 seconds", () => {
  const fast = (p95Ms: number | null) =>
    scorerStarters({ content: false, p95Ms }).find((starter) => starter.id === "fast");
  const fallback = fast(null);
  assert.equal(fallback?.name, "Answers in under 30 seconds");
  assert.deepEqual(fallback?.definition.config, { path: "duration_ms", op: "lt", value: 30_000 });
  const measured = fast(4_300);
  assert.equal(measured?.name, "Answers in under 9 seconds");
  assert.deepEqual(measured?.definition.config, { path: "duration_ms", op: "lt", value: 9_000 });
  assert.equal(fast(200)?.name, "Answers in under 1 second", "never under a second");
  const parsed = parseScorerDraft(starterDraft(measured as ScorerStarter));
  assert.ok(parsed.ok);
});

test("the loader reads content from the project's profile and the p95 only on a base", async () => {
  const facts = await loadScorerFacts("p-1", {
    content: async () => "text",
    p95: async () => 4_300,
  });
  assert.deepEqual(facts, { content: true, p95Ms: 4_300 });
  const none = await loadScorerFacts("p-1", {
    content: async () => null,
    p95: async () => {
      throw new Error("down");
    },
  });
  assert.deepEqual(none, { content: false, p95Ms: null });
  for (const kind of ["partial", "structure_only", "none_by_design"] as const) {
    const read = await loadScorerFacts("p-1", { content: async () => kind, p95: async () => null });
    assert.equal(read.content, kind === "partial", kind);
  }
});
