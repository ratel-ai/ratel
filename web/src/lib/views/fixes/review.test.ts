import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFixes } from "@/lib/views/fixes/build";
import { FIX_KIND_LABELS, FIX_KINDS } from "@/lib/views/fixes/kinds";
import {
  evidenceCells,
  filterOptions,
  isTested,
  measuredEffect,
  problemFigure,
  rowSubject,
  splitByTest,
  testMeasures,
  titleParts,
} from "@/lib/views/fixes/review";
import { fixesInput, measuredDrafts } from "@/lib/views/fixes/test-fixtures";
import type { Fix, FixSubject } from "@/lib/views/fixes/types";

const model = buildFixes(fixesInput());
const measured = buildFixes(fixesInput({ drafts: measuredDrafts({ ms: 20_000 }) }));
function byId(fixes: readonly Fix[], id: string): Fix {
  const fix = fixes.find((entry) => entry.id === id);
  assert.ok(fix, `no fix ${id}`);
  return fix;
}

test("a fix is tested when a replay or a savings figure measured it", () => {
  // A replay of past searches.
  assert.equal(isTested(byId(model.open, "rewrite:mq-lookup")), true);
  // Counted round trips alone are not a measured effect: no tokens, cost or waiting.
  assert.equal(isTested(byId(model.open, "craft:c-merge")), false);
  assert.equal(isTested(byId(measured.open, "craft:c-merge")), true);
  // Nothing measured.
  assert.equal(isTested(byId(model.open, "issue:i-retry")), false);
});

test("a session issue's expected gain is a bound, not a test: its fix is not tested", () => {
  const draft = byId(measured.open, "craft:c-merge");
  // A session issue's fix carries the most it could save, if the change ends the issue.
  const session: Fix = { ...draft, id: "session:s1", source: "session" };
  assert.ok(session.gain && session.gain.tokens !== null);
  assert.equal(isTested(session), false);
  assert.equal(measuredEffect(session), null);
  assert.deepEqual(splitByTest([session]), { tested: [], untested: [session] });
});

test("tested does not depend on the period: each tested fix shows its effect in every period", () => {
  const draft = byId(measured.open, "craft:c-merge");
  // Wasted calls alone, a few a month: they round to zero a day. They are no measured saving.
  const fewCalls: Fix = {
    ...draft,
    id: "craft:few",
    gain: {
      windowDays: 30,
      roundTrips: 0,
      calls: 10,
      tokens: null,
      usd: null,
      ms: null,
      wasted: { calls: 10, failed: true, bytes: 0 },
    },
  };
  // A saving over an unknown window has no rate in any period.
  const noWindow: Fix = {
    ...draft,
    id: "craft:nowindow",
    gain: { ...draft.gain!, windowDays: null },
  };
  assert.equal(isTested(fewCalls), false);
  assert.equal(isTested(noWindow), false);
  for (const fix of [...measured.open, ...model.open, fewCalls, noWindow])
    for (const period of ["day", "week", "month"] as const)
      assert.equal(measuredEffect(fix, period) !== null, isTested(fix), `${fix.id} ${period}`);
});

test("split by test keeps the order of each side and loses no fix", () => {
  const { tested, untested } = splitByTest(measured.open);
  assert.deepEqual(
    tested.map((fix) => fix.id),
    measured.open.filter((fix) => isTested(fix)).map((fix) => fix.id),
  );
  assert.equal(tested.length + untested.length, measured.open.length);
  assert.ok(tested.every((fix) => isTested(fix)));
  assert.ok(untested.every((fix) => !isTested(fix)));
  // Edge cases: nothing, all tested, none tested.
  assert.deepEqual(splitByTest([]), { tested: [], untested: [] });
  const onlyTested = tested.slice();
  assert.deepEqual(splitByTest(onlyTested), { tested: onlyTested, untested: [] });
  assert.deepEqual(splitByTest(untested), { tested: [], untested });
});

test("the measured effect: savings, else a replay, else nothing", () => {
  assert.deepEqual(measuredEffect(byId(measured.open, "craft:c-merge")), {
    kind: "savings",
    text: "−10k tokens · −$0.40 · −20 s waiting per month",
  });
  assert.deepEqual(measuredEffect(byId(measured.open, "craft:c-merge"), "day"), {
    kind: "savings",
    text: "−333 tokens · −$0.01 · −667 ms waiting per day",
  });
  assert.deepEqual(measuredEffect(byId(model.open, "rewrite:mq-lookup")), {
    kind: "replay",
    delta: "+40 pts",
    direction: "up",
  });
  assert.equal(measuredEffect(byId(model.open, "issue:i-retry")), null);
  assert.equal(measuredEffect(byId(model.open, "craft:c-merge")), null);
});

test("the problem: an unused tool's days, else the issue's figure, else what the source counted", () => {
  // "Not called in 30 days" says more about a retire than the issue's share of turns.
  assert.deepEqual(problemFigure(byId(model.open, "craft:c-retire")), {
    display: "30 days",
    caption: "Not called",
  });
  assert.deepEqual(problemFigure(byId(model.open, "craft:c-merge")), {
    display: "50%",
    caption: "Two tools always run together",
  });
  const rewrite = byId(model.open, "rewrite:mq-lookup");
  assert.deepEqual(problemFigure({ ...rewrite, issues: [] }), {
    display: "12",
    caption: "Searches missed it",
  });
  const once = {
    ...rewrite,
    issues: [],
    detail:
      rewrite.detail.source === "rewrite"
        ? { ...rewrite.detail, row: { ...rewrite.detail.row, missed: 1 } }
        : rewrite.detail,
  };
  assert.deepEqual(problemFigure(once), { display: "1", caption: "Search missed it" });
  const draft = byId(model.open, "craft:c-tighten");
  assert.deepEqual(problemFigure({ ...draft, issues: [] }), {
    display: "6",
    caption: "Times seen",
  });
  assert.deepEqual(
    problemFigure({
      ...draft,
      issues: [],
      evidence: { strength: "strong", label: "Strong", detail: "Seen 1,204 times in this window" },
    }),
    { display: "1,204", caption: "Times seen" },
  );
  // Nothing counted: no figure, never an invented one.
  assert.equal(problemFigure({ ...draft, issues: [], evidence: null }), null);
});

test("the evidence as one to three cells, none without evidence", () => {
  assert.equal(evidenceCells("early"), 1);
  assert.equal(evidenceCells("solid"), 2);
  assert.equal(evidenceCells("strong"), 3);
  assert.equal(evidenceCells(null), 0);
});

test("a title cut at the tool names it carries, whole names only", () => {
  assert.deepEqual(titleParts("Merge find_task and assign_task", ["find_task", "assign_task"]), [
    { text: "Merge ", tool: false },
    { text: "find_task", tool: true },
    { text: " and ", tool: false },
    { text: "assign_task", tool: true },
  ]);
  // `get_project` is not the start of `get_project_info`; the longer name stays whole.
  assert.deepEqual(titleParts("Merge get_project_info", ["get_project", "get_project_info"]), [
    { text: "Merge ", tool: false },
    { text: "get_project_info", tool: true },
  ]);
  assert.deepEqual(titleParts("Rewrite a.b's description", ["a.b"]), [
    { text: "Rewrite ", tool: false },
    { text: "a.b", tool: true },
    { text: "'s description", tool: false },
  ]);
  assert.deepEqual(titleParts("Return 5 results", []), [{ text: "Return 5 results", tool: false }]);
});

const tool = (id: string) => ({ id, label: id, href: `/t/${id}` });
const task = (id: string, label: string) => ({
  id,
  label,
  color: "chart-1" as const,
  href: `/k/${id}`,
});
const topic = (id: string, label: string) => ({ id, label, href: `/i/${id}` });
const subject = (over: Partial<FixSubject>): FixSubject => ({
  tools: [],
  tasks: [],
  topics: [],
  ...over,
});

test("a row's subject: the tools the title leaves out, else its task and intent, then +N", () => {
  // The title names both tools: the task (its chain) and the intent say where, and the rest count.
  const named = rowSubject(
    subject({
      tools: [tool("a"), tool("b")],
      tasks: [task("w1", "a > b"), task("w2", "c > a > b")],
      topics: [topic("t1", "Estimate for moving the transformer")],
    }),
    "Merge a and b",
  );
  assert.deepEqual(
    named.pins.map((pin) => [pin.param, pin.id]),
    [
      ["task", "w1"],
      ["task", "w2"],
    ],
  );
  assert.equal(named.more, 1);
  // One task: its chain and the intent.
  const one = rowSubject(
    subject({ tools: [tool("a")], tasks: [task("w1", "x > a")], topics: [topic("t1", "Ask")] }),
    "Rewrite a's description",
  );
  assert.deepEqual(
    one.pins.map((pin) => pin.param),
    ["task", "topic"],
  );
  assert.equal(one.more, 0);
  // A tool the title does not name is a pin, with its task when there is room.
  const unnamed = rowSubject(
    subject({ tools: [tool("a")], tasks: [task("w1", "x > a")] }),
    "Return 5 results per search",
  );
  assert.deepEqual(
    unnamed.pins.map((pin) => [pin.param, pin.id]),
    [
      ["tool", "a"],
      ["task", "w1"],
    ],
  );
  // Many tools the title leaves out: the first task stands for them.
  const many = rowSubject(
    subject({ tools: [tool("a"), tool("b"), tool("c")], tasks: [task("w1", "a > b > c")] }),
    "Combine 3 tools into one",
  );
  assert.deepEqual(
    many.pins.map((pin) => pin.id),
    ["w1"],
  );
  assert.equal(many.more, 0);
  // Many tools and no task: two tools, the rest counted.
  const noTask = rowSubject(
    subject({ tools: [tool("a"), tool("b"), tool("c")] }),
    "Combine 3 tools into one",
  );
  assert.deepEqual(
    noTask.pins.map((pin) => pin.id),
    ["a", "b"],
  );
  assert.equal(noTask.more, 1);
  // The title names the only tool and nothing else is known: nothing to add.
  assert.deepEqual(rowSubject(subject({ tools: [tool("a")] }), "Retire a"), { pins: [], more: 0 });
  // Nothing at all: the whole project.
  assert.deepEqual(rowSubject(subject({}), "Return 5 results"), { pins: [], more: 0 });
  // The task keeps its color for the square.
  assert.equal(one.pins[0]?.color, "chart-1");
});

test("filter options: kinds in order, tasks and tools by name, and a filter the list lost stays", () => {
  const options = filterOptions(model.open, { kind: null, task: null, tool: null });
  assert.deepEqual(
    options.kinds.map((kind) => kind.value),
    FIX_KINDS.filter((kind) => model.open.some((fix) => fix.kind === kind)),
  );
  assert.equal(options.kinds.find((kind) => kind.value === "merge")?.label, FIX_KIND_LABELS.merge);
  assert.deepEqual(
    options.tasks.map((option) => option.label),
    ["Check an order", "Hand a task over", "Notify the owner", "Rare one"],
  );
  assert.deepEqual(
    options.tools.map((option) => option.label),
    [...options.tools.map((option) => option.label)].sort((a, b) => a.localeCompare(b)),
  );
  assert.ok(options.tools.some((option) => option.value === "lookup_order"));
  assert.equal(options.intents.get("t_orders"), "Order status");
  // A task or tool in the URL that no fix has any more still shows as the picked option.
  const lost = filterOptions(model.open, { kind: "merge", task: "gone", tool: "vanished" });
  assert.ok(lost.tasks.some((option) => option.value === "gone" && option.label === "gone"));
  assert.ok(lost.tools.some((option) => option.value === "vanished"));
  // No fixes: no options, so no menus.
  const none = filterOptions([], { kind: null, task: null, tool: null });
  assert.deepEqual([none.kinds, none.tasks, none.tools], [[], [], []]);
});

test("a fix with a finished sandbox test or a finished eval with a verdict is tested, with its cases", () => {
  const merge = byId(model.open, "craft:c-merge");
  const retry = byId(model.open, "issue:i-retry");
  const done = {
    state: "done" as const,
    changed: { fixed: [{ id: "a" }, { id: "b" }], regressed: [{ id: "c" }] },
    coverage: { compared: 12 },
  };
  const measures = testMeasures({
    tests: { [merge.id]: done, [retry.id]: { ...done, state: "running" as const } },
    evals: {},
  });
  assert.equal(isTested(merge, measures), true);
  assert.equal(isTested(retry, measures), false);
  assert.deepEqual(measuredEffect(merge, "month", measures), {
    kind: "cases",
    fixed: 2,
    regressed: 1,
    compared: 12,
  });
  assert.deepEqual(splitByTest([merge, retry], measures), { tested: [merge], untested: [retry] });

  const tally = (passed: number) => ({ passed, total: 10, passRate: passed / 10, score: null });
  const evaluated = testMeasures({
    tests: {},
    evals: {
      [merge.id]: {
        state: "done",
        verdict: "better",
        before: tally(4),
        after: tally(7),
        runs: 10,
        finishedAt: null,
        stale: false,
      },
      // Too few runs, or a running eval: nothing was measured.
      [retry.id]: {
        state: "done",
        verdict: "too-few",
        before: tally(0),
        after: tally(0),
        runs: 0,
        finishedAt: null,
        stale: false,
      },
    },
  });
  assert.deepEqual(measuredEffect(merge, "month", evaluated), {
    kind: "eval",
    verdict: "better",
    before: 4,
    after: 7,
    total: 10,
  });
  assert.equal(isTested(retry, evaluated), false);
});

test("a sandbox test wins over an eval of the same fix: it compares case by case", () => {
  const merge = byId(model.open, "craft:c-merge");
  const measures = testMeasures({
    tests: {
      [merge.id]: {
        state: "done",
        changed: { fixed: [{ id: "a" }], regressed: [] },
        coverage: { compared: 6 },
      },
    },
    evals: {
      [merge.id]: {
        state: "done",
        verdict: "same",
        before: { passed: 1, total: 2, passRate: 0.5, score: null },
        after: { passed: 1, total: 2, passRate: 0.5, score: null },
        runs: 2,
        finishedAt: null,
        stale: false,
      },
    },
  });
  assert.equal(measuredEffect(merge, "month", measures)?.kind, "cases");
});

test("a test that compared no case, or an eval it could not trust, measured nothing", () => {
  const merge = byId(model.open, "craft:c-merge");
  const tally = { passed: 1, total: 2, passRate: 0.5, score: null };
  const measures = testMeasures({
    tests: {
      [merge.id]: {
        state: "done",
        changed: { fixed: [], regressed: [] },
        coverage: { compared: 0 },
      },
    },
    evals: {
      [merge.id]: {
        state: "done",
        verdict: "unreliable",
        before: tally,
        after: tally,
        runs: 2,
        finishedAt: null,
        stale: false,
      },
    },
  });
  assert.equal(isTested(merge, measures), false);
});
