import assert from "node:assert/strict";
import { test } from "node:test";
import { parseFixFilters } from "@/lib/views/fixes/href";
import {
  filterByRelease,
  parseReleaseFilter,
  pickRelease,
  pickSide,
  releaseFilterParam,
  releaseOptions,
} from "@/lib/views/fixes/release";
import { filterFixes } from "@/lib/views/fixes/select";

/** Oldest first, as `releasesFor` returns them. */
const RELEASES = [
  { release: "3.10.0", firstSeenAt: "2026-11-01T00:00:00.000Z" },
  { release: "3.11.0", firstSeenAt: "2026-11-15T00:00:00.000Z" },
  { release: "0.6.2+mac.3.12.0", firstSeenAt: "2026-12-01T00:00:00.000Z" },
];

const FIXES = [
  { id: "old", foundAt: "2026-11-10T00:00:00.000Z" },
  { id: "at", foundAt: "2026-11-15T00:00:00.000Z" },
  { id: "new", foundAt: "2026-12-05T00:00:00.000Z" },
  { id: "unknown", foundAt: null },
];

const ids = (fixes: readonly { id: string }[]) => fixes.map((fix) => fix.id);

test("the URL value is a side and the release's full value", () => {
  assert.deepEqual(parseReleaseFilter("after:3.11.0"), { side: "after", release: "3.11.0" });
  assert.deepEqual(parseReleaseFilter("before:0.6.2+mac.3.12.0"), {
    side: "before",
    release: "0.6.2+mac.3.12.0",
  });
  // A release may hold a colon: only the first one splits.
  assert.deepEqual(parseReleaseFilter("after:a:b"), { side: "after", release: "a:b" });
  for (const raw of [null, "", "3.11.0", "between:3.11.0", "after:", ":3.11.0"]) {
    assert.equal(parseReleaseFilter(raw), null, String(raw));
  }
});

test("a filter writes back the value it was read from", () => {
  for (const raw of ["after:3.11.0", "before:0.6.2+mac.3.12.0"]) {
    assert.equal(releaseFilterParam(parseReleaseFilter(raw)), raw);
  }
  assert.equal(releaseFilterParam(null), null);
  assert.equal(releaseFilterParam({ side: "before", release: "3.10.0" }), "before:3.10.0");
});

test("the URL keeps the release next to the other filters", () => {
  assert.equal(parseFixFilters({ release: "after:3.11.0" }).release, "after:3.11.0");
  assert.equal(parseFixFilters({ release: ["before:3.10.0", "x"] }).release, "before:3.10.0");
  assert.equal(parseFixFilters({}).release, null);
  // Through the URL and back: `+` survives the encoding.
  const search = new URLSearchParams({ release: "after:0.6.2+mac.3.12.0" }).toString();
  assert.equal(
    parseFixFilters(Object.fromEntries(new URLSearchParams(search))).release,
    "after:0.6.2+mac.3.12.0",
  );
});

test("after a release keeps the fixes found at or after it first showed", () => {
  assert.deepEqual(ids(filterByRelease(FIXES, "after:3.11.0", RELEASES)), ["at", "new"]);
  assert.deepEqual(ids(filterByRelease(FIXES, "after:0.6.2+mac.3.12.0", RELEASES)), ["new"]);
});

test("during a release keeps the fixes found from it until the next release; the newest runs to now", () => {
  assert.deepEqual(ids(filterByRelease(FIXES, "during:3.11.0", RELEASES)), ["at"]);
  assert.deepEqual(ids(filterByRelease(FIXES, "during:0.6.2+mac.3.12.0", RELEASES)), ["new"]);
  assert.deepEqual(ids(filterByRelease(FIXES, "during:3.10.0", RELEASES)), ["old"]);
  assert.deepEqual(parseReleaseFilter("during:3.11.0"), { side: "during", release: "3.11.0" });
});

test("before a release keeps the fixes found before it first showed", () => {
  assert.deepEqual(ids(filterByRelease(FIXES, "before:3.11.0", RELEASES)), ["old"]);
  assert.deepEqual(ids(filterByRelease(FIXES, "before:3.10.0", RELEASES)), []);
});

test("all releases, or a release the project does not have, filters nothing", () => {
  assert.deepEqual(ids(filterByRelease(FIXES, null, RELEASES)), ids(FIXES));
  assert.deepEqual(ids(filterByRelease(FIXES, "after:9.9.9", RELEASES)), ids(FIXES));
  assert.deepEqual(ids(filterByRelease(FIXES, "nonsense", RELEASES)), ids(FIXES));
  assert.deepEqual(ids(filterByRelease(FIXES, "after:3.11.0", [])), ids(FIXES));
});

test("the list's filters apply the release with the others", () => {
  const fixes = FIXES.map((fix) => ({
    ...fix,
    kind: fix.id === "new" ? ("merge" as const) : ("rewrite" as const),
    subject: { tools: [], tasks: [], topics: [] },
    issues: [],
  }));
  const filters = { kind: "rewrite" as const, task: null, tool: null, topic: null };
  assert.deepEqual(ids(filterFixes(fixes, { ...filters, release: "after:3.11.0" }, RELEASES)), [
    "at",
  ]);
  assert.deepEqual(ids(filterFixes(fixes, filters)), ["old", "at", "unknown"]);
});

test("the release list holds each release once, newest first, by its short version", () => {
  assert.deepEqual(releaseOptions(RELEASES), [
    { value: "0.6.2+mac.3.12.0", label: "3.12.0" },
    { value: "3.11.0", label: "3.11.0" },
    { value: "3.10.0", label: "3.10.0" },
  ]);
  assert.deepEqual(releaseOptions([]), []);
});

test("picking a release starts at During it; the switch keeps the release and changes the side", () => {
  assert.equal(pickRelease(null, "3.11.0"), "during:3.11.0");
  assert.equal(pickRelease("before:3.10.0", "3.11.0"), "before:3.11.0");
  assert.equal(pickRelease("after:3.11.0", null), null);
  assert.equal(pickSide("after:3.11.0", "before"), "before:3.11.0");
  assert.equal(pickSide(null, "before"), null);
});
