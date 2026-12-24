import assert from "node:assert/strict";
import { test } from "node:test";
import { traceFilterFromSearch } from "@/lib/synthesis/traces/v2/filters";
import { withReleaseSideFilter } from "@/lib/views/traces/release-side-filter";

const RELEASES = [
  { release: "1.0.0", firstSeenAt: "2026-12-01T00:00:00.000Z" },
  { release: "1.1.0", firstSeenAt: "2026-12-05T00:00:00.000Z" },
];

test("During never reads the releases", async () => {
  const search = "?prop.release=1.1.0";
  const filter = traceFilterFromSearch(search);
  const result = await withReleaseSideFilter("p", search, filter, async () => {
    throw new Error("read");
  });
  assert.equal(result, filter);
});

test("Before reads the project's releases and filters by the earlier ones", async () => {
  const search = "?prop.release=1.1.0&releaseSide=before";
  const asked: string[] = [];
  const result = await withReleaseSideFilter(
    "p1",
    search,
    traceFilterFromSearch(search),
    async (id) => {
      asked.push(id);
      return RELEASES;
    },
  );
  assert.deepEqual(asked, ["p1"]);
  assert.deepEqual(result.properties?.release, ["1.0.0"]);
});
