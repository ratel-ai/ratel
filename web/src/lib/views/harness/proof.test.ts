import assert from "node:assert/strict";
import { test } from "node:test";
import { proofOf } from "./proof";
import type { ArmName, CaseResult } from "./types";

const RESULTS = { p: "pass", f: "fail", i: "invalid" } as const;
const arm = (name: ArmName, letters: string) => ({
  arm: name,
  caseResults: [...letters].map(
    (letter, at): CaseResult => ({
      caseId: `c${at}`,
      result: RESULTS[letter as keyof typeof RESULTS],
    }),
  ),
});
const proof = (arms: ReturnType<typeof arm>[]) =>
  proofOf({
    arms,
    answers: new Map(),
    questions: new Map([["c0", "Where is it?"]]),
    readable: true,
    hrefOf: (id) => `/turns/${id}`,
  });

test("the cases that changed come first: better, then worse, then the others", () => {
  const { cases, counts } = proof([arm("baseline", "ppffi"), arm("prompt", "pfpfp")]) ?? {};
  assert.deepEqual(
    cases?.map(({ id, change }) => [id, change]),
    [
      ["c2", "better"],
      ["c1", "worse"],
      ["c0", "same"],
      ["c3", "same"],
      ["c4", "unscored"],
    ],
  );
  assert.deepEqual(counts, { better: 1, worse: 1, same: 2, unscored: 1 });
});

test("a case with no text keeps its verdict and says that the text is missing", () => {
  const [better] = proof([arm("baseline", "f"), arm("playbook", "p")])?.cases ?? [];
  assert.equal(better?.question.text, "Where is it?");
  assert.deepEqual(
    [better?.before.verdict, better?.before.answer.text, better?.after.verdict],
    ["Failed", null, "Passed"],
  );
  assert.match(better?.before.answer.missing ?? "", /did not keep/);
  assert.equal(proof([arm("baseline", "f")]), null, "one arm alone proves nothing");
});
