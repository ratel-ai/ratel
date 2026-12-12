import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareUrl,
  type ReleaseRow,
  releaseBefore,
  releaseContextAt,
  releaseTimeline,
  releaseTracesHref,
} from "./timeline";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

function row(release: string, firstSeenAt: string, over: Partial<ReleaseRow> = {}): ReleaseRow {
  return {
    release,
    firstSeenAt,
    lastSeenAt: firstSeenAt,
    traces: 100,
    errors: 2,
    costUsd: 1,
    commit: null,
    ...over,
  };
}

test("releases are ordered oldest first, each with its previous release and its rates", () => {
  const timeline = releaseTimeline([
    row("3.11.0", "2026-12-07T10:00:00Z", { errors: 8 }),
    row("3.10.1", "2026-12-03T10:00:00Z", { errors: 2, costUsd: 4 }),
  ]);
  assert.deepEqual(
    timeline.map(({ release, previous, errorRate, avgCostUsd }) => ({
      release,
      previous,
      errorRate,
      avgCostUsd,
    })),
    [
      { release: "3.10.1", previous: null, errorRate: 0.02, avgCostUsd: 0.04 },
      { release: "3.11.0", previous: "3.10.1", errorRate: 0.08, avgCostUsd: 0.01 },
    ],
  );
  assert.equal(timeline[1]?.errorRateChange, 0.06, "the change from the previous release");
  assert.equal(timeline[0]?.errorRateChange, null);
});

test("a release links its changes on GitHub when both it and the previous one have a commit there", () => {
  const timeline = releaseTimeline([
    row("3.10.1", "2026-12-03T10:00:00Z", {
      commit: {
        sha: SHA_A,
        ref: "v3.10.1-mac",
        source: "release_tag",
        repository: "beluga-labs/beluga",
      },
    }),
    row("3.11.0", "2026-12-07T10:00:00Z", {
      commit: {
        sha: SHA_B,
        ref: "v3.11.0-mac",
        source: "release_tag",
        repository: "beluga-labs/beluga",
      },
    }),
    row("3.12.0", "2026-12-09T10:00:00Z"),
  ]);
  assert.equal(timeline[0]?.changesUrl, null, "the first release has nothing to compare with");
  assert.equal(
    timeline[1]?.changesUrl,
    `https://github.com/beluga-labs/beluga/compare/${SHA_A}...${SHA_B}`,
  );
  assert.equal(timeline[2]?.changesUrl, null, "no commit, no link");
});

test("no link across two repositories", () => {
  const timeline = releaseTimeline([
    row("1.0.0", "2026-12-01T00:00:00Z", {
      commit: { sha: SHA_A, ref: null, source: "attribute", repository: "acme/api" },
    }),
    row("1.0.1", "2026-12-02T00:00:00Z", {
      commit: { sha: SHA_B, ref: null, source: "attribute", repository: "acme/web" },
    }),
  ]);
  assert.equal(timeline[1]?.changesUrl, null);
});

test("an issue started after the newest release first seen before it", () => {
  const timeline = releaseTimeline([
    row("3.10.1", "2026-12-03T10:00:00Z"),
    row("3.11.0", "2026-12-07T10:00:00Z"),
  ]);
  assert.equal(releaseBefore(timeline, "2026-12-08T09:00:00Z")?.release, "3.11.0");
  assert.equal(releaseBefore(timeline, "2026-12-05T00:00:00Z")?.release, "3.10.1");
  assert.equal(releaseBefore(timeline, "2026-12-01T00:00:00Z"), null, "before every release");
  assert.equal(releaseBefore([], "2026-12-08T09:00:00Z"), null);
});

test("the traces of a release open as the Traces list filtered on that release", () => {
  assert.equal(
    releaseTracesHref(PROJECT, "3.11.0+mac build"),
    `/project/${PROJECT}/traces?prop.release=3.11.0%2Bmac+build`,
  );
});

test("a compare link escapes the repository and keeps the shas", () => {
  assert.equal(
    compareUrl("a b/c", SHA_A, SHA_B),
    `https://github.com/a%20b/c/compare/${SHA_A}...${SHA_B}`,
  );
});

test("the release context of an issue: its release, the one before, the changes and the traces", () => {
  const timeline = releaseTimeline([
    row("3.10.1", "2026-12-03T10:00:00Z", {
      errors: 2,
      commit: {
        sha: SHA_A,
        ref: "v3.10.1-mac",
        source: "release_tag",
        repository: "beluga-labs/beluga",
      },
    }),
    row("3.11.0", "2026-12-07T10:00:00Z", {
      errors: 8,
      commit: {
        sha: SHA_B,
        ref: "v3.11.0-mac",
        source: "release_tag",
        repository: "beluga-labs/beluga",
      },
    }),
  ]);
  assert.deepEqual(releaseContextAt(PROJECT, timeline, "2026-12-08T09:00:00Z"), {
    release: "3.11.0",
    releasedAt: "2026-12-07T10:00:00Z",
    previous: "3.10.1",
    ref: "v3.11.0-mac",
    errorRate: 0.08,
    previousErrorRate: 0.02,
    changesUrl: `https://github.com/beluga-labs/beluga/compare/${SHA_A}...${SHA_B}`,
    tracesHref: `/project/${PROJECT}/traces?prop.release=3.11.0`,
  });
  assert.equal(releaseContextAt(PROJECT, timeline, "2026-12-01T00:00:00Z"), null);
});
