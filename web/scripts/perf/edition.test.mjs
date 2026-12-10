import assert from "node:assert/strict";
import { test } from "node:test";
import { branchName, eeRefFor, givenEeRefs, seededTarget, withEditionSection } from "./edition.mjs";

test("--ee-ref once is for both refs, twice is base then head", () => {
  assert.deepEqual(givenEeRefs(), [undefined, undefined]);
  assert.deepEqual(givenEeRefs(["main"]), ["main", "main"]);
  assert.deepEqual(givenEeRefs(["a", "b"]), ["a", "b"]);
  assert.throws(() => givenEeRefs(["a", "b", "c"]), /once .* or twice/);
});

test("a ref's branch name: HEAD is the checked-out branch, a commit names none", () => {
  assert.equal(branchName("HEAD", "beluga/rtl-516"), "beluga/rtl-516");
  assert.equal(branchName("HEAD", ""), null);
  assert.equal(branchName("main", "x"), "main");
  assert.equal(branchName("origin/feat/a", "x"), "feat/a");
  assert.equal(branchName("refs/heads/feat/a", "x"), "feat/a");
  assert.equal(branchName("a8739a0b", "x"), null);
  assert.equal(branchName("HEAD~1", "x"), null);
});

test("the ratel-platform ref: the given one, else the same-name branch, else main", () => {
  const has =
    (...names) =>
    (name) =>
      names.includes(name);
  const choose = (ref, exists, given) =>
    eeRefFor(ref, { given, currentBranch: "beluga/perf", exists });
  // Given wins, even when a branch of the same name exists.
  assert.equal(choose("HEAD", has("beluga/perf", "main"), "v2"), "v2");
  // The same-name branch: the checked-out one for HEAD, local before origin's.
  assert.equal(choose("HEAD", has("beluga/perf", "main")), "beluga/perf");
  assert.equal(choose("HEAD", has("origin/beluga/perf", "main")), "origin/beluga/perf");
  assert.equal(choose("feat/x", has("feat/x", "main")), "feat/x");
  // No such branch, or a commit: origin's main, else the local one.
  assert.equal(choose("HEAD", has("main", "origin/main")), "origin/main");
  assert.equal(choose("a8739a0b", has("beluga/perf", "main")), "main");
  assert.throws(() => choose("HEAD", has()), /give --ee-ref/);
});

test("the seeded project of each edition; the environment's ids win", () => {
  const seed = {
    projectId: "oss-p",
    dashboardId: "oss-d",
    cloud: { projectId: "cloud-p", dashboardId: "cloud-d" },
  };
  assert.deepEqual(seededTarget(seed, "oss"), { projectId: "oss-p", dashboardId: "oss-d" });
  assert.deepEqual(seededTarget(seed, "cloud"), { projectId: "cloud-p", dashboardId: "cloud-d" });
  assert.deepEqual(seededTarget(seed, "cloud", { PERF_PROJECT_ID: "p", PERF_DASHBOARD_ID: "d" }), {
    projectId: "p",
    dashboardId: "d",
  });
  assert.throws(
    () => seededTarget({ projectId: "oss-p", dashboardId: "oss-d" }, "cloud"),
    /perf:seed --cloud/,
  );
});

test("the baseline document: one edition's section replaced, the other kept, Cloud first", () => {
  const header = "# Baseline\n\nHow it is made.";
  const oss = withEditionSection(null, "oss", "OSS numbers v1", { header });
  assert.equal(
    oss,
    "# Baseline\n\nHow it is made.\n\n## Open-source edition\n\n<!-- perf:baseline oss -->\n\nOSS numbers v1\n\n<!-- /perf:baseline oss -->\n",
  );
  const both = withEditionSection(oss, "cloud", "Cloud numbers", { header });
  assert.ok(both.indexOf("## Cloud edition") < both.indexOf("## Open-source edition"));
  assert.match(both, /perf:baseline oss -->\n\nOSS numbers v1\n\n<!--/);
  const again = withEditionSection(both, "cloud", "Cloud numbers v2", { header: "# New header" });
  assert.match(again, /^# New header\n/);
  assert.match(again, /Cloud numbers v2/);
  assert.doesNotMatch(again, /Cloud numbers\n/);
  assert.match(again, /OSS numbers v1/);
});

test("the baseline document: what follows the editions (the staging runs) is kept", () => {
  const header = "# Baseline";
  const both = withEditionSection(
    withEditionSection(null, "oss", "OSS numbers", { header }),
    "cloud",
    "Cloud numbers",
    { header },
  );
  const withStaging = `${both}\n## Staging\n\nStaging numbers\n`;
  const again = withEditionSection(withStaging, "oss", "OSS numbers v2", { header });
  assert.match(again, /OSS numbers v2/);
  assert.ok(again.endsWith("<!-- /perf:baseline oss -->\n\n## Staging\n\nStaging numbers\n"));
  const first = withEditionSection(
    `${both}\n## Staging\n\nStaging numbers\n`,
    "cloud",
    "Cloud v2",
    {
      header,
    },
  );
  assert.equal(first.match(/## Staging/g).length, 1);
});
