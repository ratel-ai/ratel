import assert from "node:assert/strict";
import { test } from "node:test";
import type { Release, ReleaseContext } from "@/lib/views/repositories/releases/timeline";
import { percent, releaseContextView, releaseRowView, releasesPage } from "./releases-view";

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

test("an issue's release is one short row: the release, the error change, and a tooltip", () => {
  assert.deepEqual(releaseContextView(context, "2026-12-08T10:00:00Z"), {
    release: "3.11.0",
    errors: { from: "2%", to: "8%", worse: true },
    title:
      "In use when Ratel first saw this, 1 day after it shipped (tag v3.11.0-mac). Errors 2% in 3.10.1, 8% in 3.11.0.",
  });
});

test("no previous release: no error change; long after: the tooltip only names the release in use", () => {
  const view = releaseContextView(
    { ...context, ref: null, previous: null, previousErrorRate: null },
    "2026-12-20T10:00:00Z",
  );
  assert.equal(view.errors, null);
  assert.equal(view.title, "In use when Ratel first saw this, 13 days after it shipped.");
  assert.equal(
    releaseContextView(
      { ...context, ref: null, previous: null, previousErrorRate: null },
      "2026-12-07T11:00:00Z",
    ).title,
    "In use when Ratel first saw this, the day it shipped.",
  );
  assert.equal(
    releaseContextView(
      { ...context, errorRate: 0.01, previousErrorRate: 0.03 },
      "2026-12-08T10:00:00Z",
    ).errors?.worse,
    false,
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
    cost: "$0.0100",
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

test("the Releases table shows the newest releases first, a page at a time", () => {
  const releases = ["1.0.0", "1.1.0", "1.2.0", "1.3.0"].map((release) => ({ release }));
  assert.deepEqual(releasesPage(releases, 2), {
    rows: [{ release: "1.3.0" }, { release: "1.2.0" }],
    more: 2,
  });
  assert.deepEqual(releasesPage(releases, 5), {
    rows: [{ release: "1.3.0" }, { release: "1.2.0" }, { release: "1.1.0" }, { release: "1.0.0" }],
    more: 0,
  });
});
