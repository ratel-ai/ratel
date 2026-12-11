import assert from "node:assert/strict";
import { test } from "node:test";
import { armSearchHits } from "./search-hits";
import type { ArmSearchSpan } from "./types";

function search(arm: string, reported: number | null, returned: number): ArmSearchSpan {
  return {
    arm,
    traceId: "t",
    spanId: `${arm}-${reported}-${returned}`,
    reportedHitCount: reported,
    hits: Array.from({ length: returned }, (_, rank) => ({
      type: "tool" as const,
      id: `tool-${rank}`,
      rank: rank + 1,
      score: null,
    })),
  };
}

test("each arm's hits per search: what the agent got apart from what the inner search found", () => {
  const hits = armSearchHits([
    search("ratel", 45, 3),
    search("ratel", 46, 3),
    search("control", 8, 8),
  ]);
  assert.deepEqual(hits.get("ratel"), { searches: 2, returnedHits: 3, innerSearchHits: 45.5 });
  assert.deepEqual(hits.get("control"), { searches: 1, returnedHits: 8, innerSearchHits: 8 });
});

test("no stored hits or no reported count reads null, never 0", () => {
  const hits = armSearchHits([search("a", null, 0), search("a", null, 0)]);
  assert.deepEqual(hits.get("a"), { searches: 2, returnedHits: null, innerSearchHits: null });
});

test("an arm with no search is absent", () => {
  assert.equal(armSearchHits([]).size, 0);
});
