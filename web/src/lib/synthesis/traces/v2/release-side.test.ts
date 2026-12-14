import assert from "node:assert/strict";
import { test } from "node:test";
import {
  filterChips,
  hasFilters,
  rollupFilterQuery,
  traceFilterFromSearch,
  withoutChip,
  withoutFilters,
} from "@/lib/synthesis/traces/v2/filters";
import {
  NO_RELEASE,
  RELEASE_SIDE_PARAM,
  releaseSideOf,
  releasesForSide,
  withReleaseSide,
  withReleaseSideApplied,
} from "@/lib/synthesis/traces/v2/release-side";

/** Oldest first, as the Releases table orders them. */
const RELEASES = [
  { release: "0.6.0+mac.3.9.0", firstSeenAt: "2026-12-01T00:00:00.000Z" },
  { release: "0.6.1+mac.3.10.0", firstSeenAt: "2026-12-03T00:00:00.000Z" },
  { release: "0.6.2+mac.3.10.1", firstSeenAt: "2026-12-05T00:00:00.000Z" },
  { release: "0.6.3+mac.3.11.0", firstSeenAt: "2026-12-08T00:00:00.000Z" },
];
const PICKED = "0.6.2+mac.3.10.1";
const search = (side?: string) =>
  `?prop.release=${encodeURIComponent(PICKED)}${side ? `&${RELEASE_SIDE_PARAM}=${side}` : ""}`;

test("releaseSideOf reads one picked release, During when no side is given", () => {
  assert.deepEqual(releaseSideOf(search()), { release: PICKED, side: "during" });
  assert.deepEqual(releaseSideOf(search("before")), { release: PICKED, side: "before" });
  assert.deepEqual(releaseSideOf(search("after")), { release: PICKED, side: "after" });
});

test("releaseSideOf has no side without exactly one release, and reads an unknown side as During", () => {
  assert.equal(releaseSideOf("?releaseSide=before"), null);
  assert.equal(releaseSideOf("?prop.release=a&prop.release=b&releaseSide=before"), null);
  assert.deepEqual(releaseSideOf(search("sideways")), { release: PICKED, side: "during" });
});

test("withReleaseSide writes Before and After, and During drops the parameter", () => {
  const before = withReleaseSide(`${search()}&cursor=abc`, "before");
  assert.equal(new URLSearchParams(before).get(RELEASE_SIDE_PARAM), "before");
  // A new side is a new list: the old page goes.
  assert.equal(new URLSearchParams(before).get("cursor"), null);
  assert.equal(
    new URLSearchParams(withReleaseSide(before, "during")).has(RELEASE_SIDE_PARAM),
    false,
  );
});

test("releasesForSide: Before is the releases first seen earlier", () => {
  assert.deepEqual(releasesForSide({ release: PICKED, side: "before" }, RELEASES), [
    "0.6.0+mac.3.9.0",
    "0.6.1+mac.3.10.0",
  ]);
});

test("releasesForSide: After is the release and the ones first seen later, as Fixes reads it", () => {
  assert.deepEqual(releasesForSide({ release: PICKED, side: "after" }, RELEASES), [
    PICKED,
    "0.6.3+mac.3.11.0",
  ]);
});

test("releasesForSide orders by first seen, whatever order the releases come in", () => {
  const newestFirst = [...RELEASES].reverse();
  assert.deepEqual(releasesForSide({ release: PICKED, side: "before" }, newestFirst), [
    "0.6.0+mac.3.9.0",
    "0.6.1+mac.3.10.0",
  ]);
});

test("releasesForSide: During, or a release the project does not list, is the release alone", () => {
  assert.deepEqual(releasesForSide({ release: PICKED, side: "during" }, RELEASES), [PICKED]);
  assert.deepEqual(releasesForSide({ release: "9.9.9", side: "before" }, RELEASES), ["9.9.9"]);
});

test("releasesForSide: Before the oldest release matches no trace, never every trace", () => {
  assert.deepEqual(releasesForSide({ release: "0.6.0+mac.3.9.0", side: "before" }, RELEASES), [
    NO_RELEASE,
  ]);
});

test("withReleaseSideApplied puts the side's releases in the filter and keeps the rest", () => {
  const text = `${search("before")}&facetModel=gpt-5`;
  const applied = withReleaseSideApplied(traceFilterFromSearch(text), text, RELEASES);
  assert.deepEqual(applied.properties?.release, ["0.6.0+mac.3.9.0", "0.6.1+mac.3.10.0"]);
  assert.deepEqual(applied.models, ["gpt-5"]);
});

test("withReleaseSideApplied leaves a During filter as it was", () => {
  const filter = traceFilterFromSearch(search());
  assert.equal(withReleaseSideApplied(filter, search(), RELEASES), filter);
});

test("the side is a rollup filter: a next page keeps it, Clear filters and the chip drop it", () => {
  const text = search("after");
  assert.equal(rollupFilterQuery(text).get(RELEASE_SIDE_PARAM), "after");
  assert.equal(new URLSearchParams(withoutFilters("rollup", text)).has(RELEASE_SIDE_PARAM), false);
  const chip = filterChips("rollup", text).find(({ field }) => field === "Release is");
  assert.ok(chip);
  assert.equal(new URLSearchParams(withoutChip(text, chip)).has(RELEASE_SIDE_PARAM), false);
  assert.equal(hasFilters("rollup", text), true);
});
