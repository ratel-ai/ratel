import assert from "node:assert/strict";
import { test } from "node:test";
import { qualityReportHref, reportWindowDays } from "./report-href";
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

test("the report link names the project, the calibration and the window", () => {
  assert.equal(
    qualityReportHref("project-1", "reranker shadow/v2", 30),
    "/report/quality/project-1?calibration=reranker%20shadow%2Fv2&days=30",
  );
});

test("the window is the page's range in whole days, never less than one", () => {
  const since = new Date("2026-10-01T00:00:00.000Z");
  assert.equal(reportWindowDays({ since, until: new Date("2026-10-31T00:00:00.000Z") }), 30);
  assert.equal(reportWindowDays({ since, until: new Date("2026-10-07T13:00:00.000Z") }), 7);
  assert.equal(reportWindowDays({ since, until: new Date("2026-10-01T02:00:00.000Z") }), 1);
});
