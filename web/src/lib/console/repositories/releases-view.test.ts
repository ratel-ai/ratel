import assert from "node:assert/strict";
import { test } from "node:test";
import type { Release, ReleaseContext } from "@/lib/views/repositories/releases/timeline";
import { percent, releaseContextText, releaseRowView } from "./releases-view";

const context: ReleaseContext = {
  release: "3.11.0",
  releasedAt: "2026-12-07T10:00:00Z",
  previous: "3.10.1",
  ref: "v3.11.0-mac",
  errorRate: 0.08,
  previousErrorRate: 0.02,
  changesUrl: "https://github.com/beluga-labs/beluga/compare/a...b",
  tracesHref: "/project/p/traces?prop.release=3.11.0",
};

test("an issue says which release it started with, how long after, and how errors moved", () => {
  assert.equal(
    releaseContextText(context, "2026-12-08T10:00:00Z"),
    "Ratel first saw this 1 day after release 3.11.0 (tag v3.11.0-mac). Errors 2% in 3.10.1 → 8% in 3.11.0.",
  );
});

test("the same hour, no tag, no previous release", () => {
  assert.equal(
    releaseContextText(
      { ...context, ref: null, previous: null, previousErrorRate: null },
      "2026-12-07T10:30:00Z",
    ),
    "Ratel first saw this within a day of release 3.11.0.",
  );
});

test("long after a release, it does not claim the release started it", () => {
  assert.equal(
    releaseContextText(
      { ...context, ref: null, previous: null, previousErrorRate: null },
      "2026-12-20T10:00:00Z",
    ),
    "Ratel first saw this while 3.11.0 was the newest release (13 days after it shipped).",
  );
});

test("rates show as whole percents, a small one with one decimal", () => {
  assert.equal(percent(0.08), "8%");
  assert.equal(percent(0.004), "0.4%");
  assert.equal(percent(0), "0%");
});

test("a release row shows its rate, its change from the previous release and its commit", () => {
  const commit = {
    sha: "c".repeat(40),
    ref: "v3.11.0-mac",
    source: "release_tag",
    repository: "beluga-labs/beluga",
  };
  const release: Release = {
    release: "3.11.0",
    firstSeenAt: "2026-12-07T10:00:00Z",
    lastSeenAt: "2026-12-08T10:00:00Z",
    traces: 1240,
    errors: 99,
    costUsd: 12.4,
    commit,
    previous: "3.10.1",
    errorRate: 0.0798,
    avgCostUsd: 0.01,
    errorRateChange: 0.06,
    changesUrl: "https://github.com/x",
  };
  assert.deepEqual(releaseRowView(release), {
    errorRate: "8%",
    change: { text: "+6 pts", worse: true },
    cost: "$0.0100 per trace",
    commit: "v3.11.0-mac",
  });
  assert.deepEqual(
    releaseRowView({
      ...release,
      errorRateChange: -0.02,
      commit: { ...commit, ref: null },
    }).change,
    { text: "−2 pts", worse: false },
  );
  assert.equal(releaseRowView({ ...release, commit: { ...commit, ref: null } }).commit, "ccccccc");
  assert.equal(releaseRowView({ ...release, errorRateChange: null, commit: null }).change, null);
  assert.equal(releaseRowView({ ...release, commit: null }).commit, null);
});
