import assert from "node:assert/strict";
import { test } from "node:test";
import { reasonsOf } from "./variant-score";

test("a failed scorer reads as a rule that the run broke, also when its name says 'not'", () => {
  const why = "No, with a confidence of 60%. The agent's output goes against it.";
  const scorer = { scorerId: "s1", kind: "judge", gating: true, reason: why } as const;
  const reasons = reasonsOf([
    {
      reason: null,
      scorers: [
        { ...scorer, name: "The reply does not talk about its own limits", status: "fail" },
        { ...scorer, name: "Opens a ticket", status: "pass" },
      ],
    },
  ]);
  assert.deepEqual(reasons, [
    `The run broke the rule "The reply does not talk about its own limits". ${why}`,
  ]);
});
