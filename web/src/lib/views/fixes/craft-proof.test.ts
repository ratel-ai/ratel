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
