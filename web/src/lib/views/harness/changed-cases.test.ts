import assert from "node:assert/strict";
import { test } from "node:test";
import { changedCases } from "./changed-cases";
import type { ArmName, CaseResult } from "./types";

/** One letter for each case: p(ass), f(ail) or i(nvalid). */
function arm(name: ArmName, results: string) {
  const words = { p: "pass", f: "fail", i: "invalid" } as const;
  const caseResults = [...results].map(
    (letter, at): CaseResult => ({ caseId: `c${at}`, result: words[letter as keyof typeof words] }),
  );
  return { arm: name, caseResults };
}

test("the changed cases name what got better and what got worse", () => {
  const arms = [arm("baseline", "pfpfi"), arm("prompt", "fppip")];
  assert.deepEqual(changedCases(arms, "prompt"), { better: ["c1"], worse: ["c0"] });
  assert.equal(changedCases(arms, "playbook"), null);
});
