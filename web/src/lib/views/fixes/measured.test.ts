import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fixProblem,
  hasMeasuredEffect,
  MEASURED_GROUP_TITLES,
  measuredSections,
  titleParts,
} from "@/lib/views/fixes/measured";
import type { FixEffect, FixIssueRef } from "@/lib/views/fixes/types";

const EFFECT: FixEffect = {
  value: "−51 s waiting per month",
  figure: "−51 s",
  unit: "",
  detail: null,
  tone: "good",
  basis: "runs",
  also: [],
};

function row(id: string, effect: FixEffect | null) {
  return { id, effect };
}

test("a fix is tested when its source measured an effect, better or worse", () => {
  assert.equal(hasMeasuredEffect(row("a", EFFECT)), true);
  assert.equal(hasMeasuredEffect(row("b", { ...EFFECT, tone: "bad" })), true);
  assert.equal(hasMeasuredEffect(row("c", null)), false);
});

test("tested fixes come first, each group keeps the list's order, no empty group", () => {
  const fixes = [row("u1", null), row("t1", EFFECT), row("u2", null), row("t2", EFFECT)];
  const sections = measuredSections(fixes);
  assert.deepEqual(
    sections.map((section) => [section.group, section.fixes.map((fix) => fix.id)]),
    [
      ["tested", ["t1", "t2"]],
      ["untested", ["u1", "u2"]],
    ],
  );
  assert.deepEqual(
    measuredSections([row("u1", null)]).map((section) => section.group),
    ["untested"],
  );
  assert.deepEqual(measuredSections([]), []);
});

test("no untested fix sits above a tested fix, whatever the order in", () => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  for (let mask = 0; mask < 1 << ids.length; mask++) {
    const fixes = ids.map((id, index) => row(id, mask & (1 << index) ? EFFECT : null));
    const flat = measuredSections(fixes).flatMap((section) => section.fixes);
    const firstUntested = flat.findIndex((fix) => !hasMeasuredEffect(fix));
    const lastTested = flat.findLastIndex((fix) => hasMeasuredEffect(fix));
    assert.ok(firstUntested === -1 || lastTested < firstUntested, String(mask));
    assert.equal(flat.length, fixes.length);
  }
});

test("the groups are titled by what a reader can trust", () => {
  assert.deepEqual(MEASURED_GROUP_TITLES, {
    tested: "Tested on your past runs",
    untested: "Not tested yet",
  });
});

test("a title marks each tool name it holds, and keeps the rest as words", () => {
  assert.deepEqual(
    titleParts("Rewrite get_project_schedule's searchable description", ["get_project_schedule"]),
    [
      { text: "Rewrite ", name: false },
      { text: "get_project_schedule", name: true },
      { text: "'s searchable description", name: false },
    ],
  );
  assert.deepEqual(
    titleParts("Merge get_change_order and estimate_change_order", [
      "get_change_order",
      "estimate_change_order",
    ]).filter((part) => part.name),
    [
      { text: "get_change_order", name: true },
      { text: "estimate_change_order", name: true },
    ],
  );
});

test("a longer tool name wins over a shorter one it contains", () => {
  assert.deepEqual(
    titleParts("Merge get_order and get_order_status", ["get_order", "get_order_status"]),
    [
      { text: "Merge ", name: false },
      { text: "get_order", name: true },
      { text: " and ", name: false },
      { text: "get_order_status", name: true },
    ],
  );
});

test("a name inside a longer word is not a tool name", () => {
  assert.deepEqual(titleParts("Retire notify_team_v2", ["notify_team"]), [
    { text: "Retire notify_team_v2", name: false },
  ]);
  assert.deepEqual(titleParts("Add a skill", []), [{ text: "Add a skill", name: false }]);
});

const ISSUE: FixIssueRef = {
  id: "i1",
  kind: "co-occur",
  title: "Two tools always run together",
  claim: "",
  cost: "",
  figure: { display: "100%", caption: "of runs" },
  href: "/health#signal-i1",
};

test("the problem is the worst issue the fix resolves, with its figure; else none", () => {
  assert.deepEqual(fixProblem({ issues: [ISSUE, { ...ISSUE, id: "i2", title: "Other" }] }), {
    label: "Two tools always run together",
    figure: "100%",
  });
  assert.deepEqual(fixProblem({ issues: [{ ...ISSUE, figure: null }] }), {
    label: "Two tools always run together",
    figure: null,
  });
  assert.equal(fixProblem({ issues: [] }), null);
});
