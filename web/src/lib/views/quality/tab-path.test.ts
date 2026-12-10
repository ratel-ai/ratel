import assert from "node:assert/strict";
import { test } from "node:test";
import { qualityTabFromPath } from "./tab-path";

const root = "/project/p1";

test("a Quality skeleton selects the tab its address lands on", () => {
  assert.equal(qualityTabFromPath(`${root}/quality`), "misses");
  assert.equal(qualityTabFromPath(`${root}/quality/descriptions`), "descriptions");
  assert.equal(qualityTabFromPath(`${root}/quality/experiments`), "experiments");
});

test("the old addresses select the tab they redirect to", () => {
  assert.equal(qualityTabFromPath(`${root}/quality/suggestions`), "descriptions");
  assert.equal(qualityTabFromPath(`${root}/improvement/match-quality`), "descriptions");
  assert.equal(qualityTabFromPath(`${root}/calibration`), "experiments");
  assert.equal(qualityTabFromPath(`${root}/calibration/exp-1`), "experiments");
});

test("anything else reads as the first tab", () => {
  assert.equal(qualityTabFromPath(""), "misses");
  assert.equal(qualityTabFromPath(`${root}/quality/descriptionsx`), "misses");
});
