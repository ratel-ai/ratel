import assert from "node:assert/strict";
import { test } from "node:test";
import { type ReleaseServiceDeps, releaseContextFor, releasesFor } from "./service";
import type { ReleaseRow } from "./timeline";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ROWS: ReleaseRow[] = [
  {
    release: "3.11.0",
    firstSeenAt: "2026-12-07T10:00:00Z",
    lastSeenAt: "2026-12-08T00:00:00Z",
    traces: 10,
    errors: 1,
    costUsd: 1,
    commit: null,
  },
  {
    release: "3.10.1",
    firstSeenAt: "2026-12-03T10:00:00Z",
    lastSeenAt: "2026-12-06T00:00:00Z",
    traces: 10,
    errors: 0,
    costUsd: 1,
    commit: null,
  },
];

function deps(over: Partial<ReleaseServiceDeps> = {}): ReleaseServiceDeps & { reads: number } {
  const state = { reads: 0 };
  return Object.assign(state, {
    enabled: async () => true,
    hasLinkedRepository: async () => true,
    listReleases: async () => {
      state.reads += 1;
      return ROWS;
    },
    ...over,
  });
}

test("a project with a linked repository gets its releases, oldest first", async () => {
  const releases = await releasesFor(PROJECT, deps());
  assert.deepEqual(
    releases.map((r) => r.release),
    ["3.10.1", "3.11.0"],
  );
});

test("nothing, and no read, without a linked repository or with the flag off", async () => {
  const noRepo = deps({ hasLinkedRepository: async () => false });
  assert.deepEqual(await releasesFor(PROJECT, noRepo), []);
  assert.equal(await releaseContextFor(PROJECT, "2026-12-08T00:00:00Z", noRepo), null);
  assert.equal(noRepo.reads, 0);
  const off = deps({ enabled: async () => false });
  assert.equal(await releaseContextFor(PROJECT, "2026-12-08T00:00:00Z", off), null);
  assert.equal(off.reads, 0);
});

test("an issue's release context names the release it started with", async () => {
  const context = await releaseContextFor(PROJECT, "2026-12-08T00:00:00Z", deps());
  assert.equal(context?.release, "3.11.0");
  assert.equal(context?.previous, "3.10.1");
});

test("a time that is not a date gives no context", async () => {
  assert.equal(await releaseContextFor(PROJECT, "yesterday", deps()), null);
});
