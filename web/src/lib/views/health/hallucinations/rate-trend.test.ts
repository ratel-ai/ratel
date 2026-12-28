import assert from "node:assert/strict";
import { test } from "node:test";
import { dailyRates } from "@/lib/views/health/hallucinations/rate-card";

test("each day's rate is its turns with a finding over its closed turns; a day with no turn has none", () => {
  assert.deepEqual(
    dailyRates(
      4,
      new Map([
        [0, 10],
        [2, 4],
        [3, 5],
      ]),
      new Map([
        [0, 1],
        [3, 5],
        [9, 3],
      ]),
    ),
    [0.1, null, 0, 1],
  );
  assert.deepEqual(
    dailyRates(2, new Map([[1, 1]]), new Map([[1, 4]])),
    [null, 1],
    "never above all",
  );
});
