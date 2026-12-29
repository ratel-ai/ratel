import assert from "node:assert/strict";
import { test } from "node:test";
import { changedCases, contributionOf } from "./contribution";
import type { ArmName, CaseResult } from "./types";

/** One letter for each case: p(ass), f(ail) or i(nvalid). */
function arm(name: ArmName, results: string) {
  const words = { p: "pass", f: "fail", i: "invalid" } as const;
  const caseResults = [...results].map(
    (letter, at): CaseResult => ({ caseId: `c${at}`, result: words[letter as keyof typeof words] }),
  );
  return { arm: name, caseResults };
}

const near = (actual: number | undefined, expected: number) =>
  assert.ok(Math.abs((actual ?? Number.NaN) - expected) < 1e-9, `${actual} is not ${expected}`);

test("the shares are the mean of a candidate's gain alone and beside the other one", () => {
  // Pass rates: A 0.2, B 0.4, C 0.6, D 1.0.
  const arms = [
    arm("baseline", "pffff"),
    arm("prompt", "ppfff"),
    arm("playbook", "pffpp"),
    arm("both", "ppppp"),
  ];
  const result = contributionOf(arms, "seed");
  assert.equal(result?.cases, 5);
  near(result?.prompt.share, 0.3);
  near(result?.playbook.share, 0.5);
  for (const share of [result?.prompt, result?.playbook]) {
    assert.ok(share && share.low <= share.share && share.share <= share.high);
  }
  assert.deepEqual(contributionOf(arms.toReversed(), "seed"), result, "the same each time");
});

test("a candidate that harms has a negative share, and one that changes nothing has 0", () => {
  const result = contributionOf(
    [arm("baseline", "pp"), arm("prompt", "ff"), arm("playbook", "pp"), arm("both", "ff")],
    "seed",
  );
  assert.deepEqual(result?.prompt, { share: -1, low: -1, high: -1 });
  assert.deepEqual(result?.playbook, { share: 0, low: 0, high: 0 });
});

test("only a case that is valid in each arm counts", () => {
  const result = contributionOf(
    [arm("baseline", "ffi"), arm("prompt", "pfp"), arm("playbook", "ffp"), arm("both", "pip")],
    "seed",
  );
  assert.equal(result?.cases, 1);
  assert.equal(result?.prompt.share, 1);
});

test("with fewer than four arms, or no case that is valid in all, there are no shares", () => {
  const arms = [arm("baseline", "f"), arm("prompt", "p"), arm("playbook", "p"), arm("both", "p")];
  for (const { arm: left } of arms) {
    assert.equal(
      contributionOf(
        arms.filter((one) => one.arm !== left),
        "seed",
      ),
      null,
      left,
    );
  }
  const unfinished = arms.map((one) => (one.arm === "both" ? { ...one, caseResults: null } : one));
  assert.equal(contributionOf(unfinished, "seed"), null);
  assert.equal(contributionOf([...arms.slice(0, 3), arm("both", "i")], "seed"), null);
});

test("the changed cases name what got better and what got worse", () => {
  const arms = [arm("baseline", "pfpfi"), arm("prompt", "fppip")];
  assert.deepEqual(changedCases(arms, "prompt"), { better: ["c1"], worse: ["c0"] });
  assert.equal(changedCases(arms, "both"), null);
});
