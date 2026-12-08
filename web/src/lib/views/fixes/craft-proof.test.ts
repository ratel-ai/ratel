import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFixes } from "./build";
import { craftOffered, searchesFact } from "./craft-proof";
import { CRAFTS, fixesInput } from "./test-fixtures";

const base = CRAFTS.find((draft) => draft.kind === "rewrite_tool")!;
const better = {
  ...base,
  detail: { ...base.detail, replay: { verdict: "better" as const, delta: null } },
};
const missed = {
  kind: "buried_tool",
  subjectKind: "tool",
  toolIds: [base.toolIds[0]!],
  taskId: null,
};

test("rewrite regression: a rewrite that breaks a search for another tool is not offered", () => {
  const searches = (brokenOther: number) => ({
    fixed: 9,
    broken: brokenOther + 1,
    brokenOther,
    of: 40,
  });
  assert.equal(craftOffered(better, [missed]), true, "a replay stored before it was counted");
  assert.equal(craftOffered({ ...better, searches: searches(0) }, [missed]), true);
  assert.equal(craftOffered({ ...better, searches: searches(1) }, [missed]), false);
});

test("rewrite regression: the stored searches fact, in plain words", () => {
  assert.deepEqual(searchesFact({ fixed: 12, broken: 1, brokenOther: 0, of: 1200 }), {
    label: "Stored searches",
    value: "12 fixed, 1 broken, of 1,200 replayed",
  });
});

test("rewrite regression: the fact is added to the draft with proven fixes only", () => {
  const draft = { ...better, searches: { fixed: 5, broken: 0, brokenOther: 0, of: 30 } };
  const facts = (provenOnly: boolean) =>
    buildFixes(fixesInput({ drafts: [draft], rewrites: [], provenOnly }))
      .open.flatMap((fix) => (fix.detail && "facts" in fix.detail ? fix.detail.facts : []))
      .filter((fact) => fact.label === "Stored searches");
  assert.deepEqual(facts(false), []);
  assert.deepEqual(
    facts(true).map((fact) => fact.value),
    ["5 fixed, 0 broken, of 30 replayed"],
  );
});

test("a merge, a fold or a combined chain is offered only for a pair a session issue shows chained", () => {
  const merge = CRAFTS.find((draft) => draft.kind === "merge_tools")!;
  const pair = [...merge.toolIds];
  assert.equal(craftOffered(merge, []), false);
  assert.equal(craftOffered(merge, [], [pair]), true);
  assert.equal(craftOffered(merge, [], [[...pair].reverse()]), true);
  assert.equal(craftOffered(merge, [], [[pair[0]!, "another_tool"]]), false);
  for (const kind of ["fold_prerequisite", "compose_chain"] as const)
    assert.equal(craftOffered({ ...merge, kind }, [], [pair]), true, kind);
  // A change of more tools than the pair is not what the issue shows.
  assert.equal(craftOffered({ ...merge, toolIds: [...pair, "third_tool"] }, [], [pair]), false);
  // The other drafted changes stay as they were.
  for (const kind of ["deprecate_tool", "parallel_pair", "tighten_schema", "split_by_use"] as const)
    assert.equal(craftOffered({ ...merge, kind }, [], [pair]), false, kind);
  // A rewrite keeps its own rule, whatever is chained.
  assert.equal(craftOffered(better, [missed], [pair]), true);
  assert.equal(craftOffered(base, [missed], [[base.toolIds[0]!, "x"]]), false);
});
