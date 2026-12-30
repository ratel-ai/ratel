import assert from "node:assert/strict";
import { test } from "node:test";
import {
  groupAbilities,
  missingAbilityRows,
  type RefusedTask,
} from "@/lib/views/health/missing-abilities/model";
import { issueFixLinks } from "@/lib/views/health/session-issues/fix-links";
import { insightIdOf } from "@/lib/views/lineage/loop-refs";
import { type AbilityFixes, abilityFixInputs, abilityFixLinks, provenTest } from "./ability-fixes";
import { measureAbility } from "./ability-measure";
import { buildFixes } from "./build";
import { isTested, measuredEffect, testMeasures } from "./review";
import { findFix } from "./select";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 23);
const idOf = (key: string) => `missing_ability:${key === "other" ? key : "abc123"}`;

/** Tasks that asked for one ability (or none that can be named), `age` days ago, a session each. */
const refused = (count: number, named = true, age = 1): RefusedTask[] =>
  Array.from({ length: count }, (_, i) => ({
    taskId: `t${named}${age}-${i}`,
    sessionId: `s${named}${age}-${i}`,
    endedAt: new Date(NOW - age * DAY - i * 1_000),
    ability: named ? { act: "schedule", object: "inspection", plural: true } : null,
  }));

function read(tasks: RefusedTask[], mayRead = true) {
  const grouped = groupAbilities(tasks, 5);
  const rows = missingAbilityRows(grouped, {
    windowDays: 30,
    mayRead,
    idOf,
    recent: { since: new Date(NOW - 30 * DAY), minSessions: 5 },
  });
  return { rows, inputs: abilityFixInputs(rows, grouped, idOf) };
}

const model = (open: AbilityFixes["open"], applied: AbilityFixes["applied"] = []) =>
  buildFixes({
    projectId: "p1",
    names: new Map(),
    rewrites: null,
    drafts: [],
    issues: [],
    tasks: [],
    topics: [],
    overridesAdopted: null,
    provenOnly: true,
    abilities: { open, applied, archived: [] },
  });

test("a named ability is a tool to build, in the shape of every other fix", () => {
  const { inputs } = read(refused(7));
  const [fix, ...rest] = model(inputs).open;
  assert.ok(fix);
  assert.equal(rest.length, 0);
  assert.equal(fix.title, "Build a tool to schedule inspections");
  assert.deepEqual([fix.kind, fix.group, fix.source], ["build", "tools", "ability"]);
  assert.equal(fix.why, "The agent refused 7 requests because it cannot schedule inspections.");
  assert.equal(fix.evidence?.detail, "Seen in 7 sessions · 7 refused requests");
  assert.match(fix.actions.copy?.text ?? "", /Give the agent a tool to schedule inspections/);
  // The problem has a general name; the fix title and the claim say which tool.
  assert.equal(fix.issues[0]?.title, "Missing tool");
  assert.match(fix.issues[0]?.claim ?? "", /cannot schedule inspections/);
  assert.equal(fix.issues[0]?.sessions?.length, 5);
});

test("it can be archived, and claims no gain: a refusal is no failed task", () => {
  const fix = model(read(refused(7)).inputs).open[0]!;
  assert.equal(fix.actions.dismiss, true);
  assert.equal(fix.actions.markApplied, undefined);
  assert.equal(isTested(fix), false);
  assert.doesNotMatch(JSON.stringify(fix), /task completion|successful task|failed task/i);
});

const TOOL = {
  name: "schedule_inspection",
  description: "Book an inspection.",
  parameters: {
    type: "object",
    properties: {
      project_id: { type: "string", description: "The project" },
      note: { type: "string" },
    },
    required: ["project_id"],
  },
  replaces: [],
  added: true,
};
/** 7 of 8 refused requests done, and 5 good runs that stayed good. */
const TESTED = { refused: 8, solved: 7, good: 5, broken: 0 };
const drafted = (over: object = {}) => {
  const [input] = read(refused(7)).inputs;
  return model([{ ...input!, tool: TOOL, ...over }]).open[0]!;
};

test("the instructions hold the very definition that was tested, as JSON", () => {
  const text = drafted().actions.copy?.text ?? "";
  const json = /```json\n([\s\S]*?)\n```/.exec(text)?.[1] ?? "";
  assert.deepEqual(JSON.parse(json), {
    name: TOOL.name,
    description: TOOL.description,
    inputSchema: TOOL.parameters,
  });
  assert.match(text, /build no tool\. Say in the agent's instructions that it cannot/);
  assert.doesNotMatch(text, /Tested on past runs/);
});

test("the instructions say what the test measured, and what it did not", () => {
  const text = drafted({ test: TESTED }).actions.copy?.text ?? "";
  assert.match(
    text,
    /replayed 13 past runs\. With the tool, the agent did 7 of 8 requests it had refused\. All 5 good runs/,
  );
  assert.match(text, /the connection to the real system is not tested yet/);
});

test("the steps look for the real system first, and never fake it or make a real booking", () => {
  const text = drafted({ test: TESTED }).actions.copy?.text ?? "";
  assert.match(text, /stop and ask the user which one to use\. Do not build a stand-in/);
  assert.match(text, /first asks the person to confirm/);
  assert.match(text, /never with a real booking or payment/);
  assert.doesNotMatch(text, /tools named above/);
  // `get_fix` cuts the text at 4,000 characters: the steps must arrive whole.
  assert.ok(text.length < 4_000, String(text.length));
});

test("the panel says the change in words, without the schema", () => {
  const { detail } = drafted();
  assert.ok(detail.source === "session");
  assert.equal(
    detail.suggestions?.[0]?.steps[0],
    "Add `schedule_inspection`: Book an inspection. It needs `project_id` and can take `note`.",
  );
});

/** `failed` of `total` tasks, one a session, `from` to `to` days ago. */
const tasksOf = (name: string, total: number, failed: number, from: number, to: number) =>
  Array.from({ length: total }, (_, i) => ({
    taskId: `${name}${i}`,
    sessionId: `${name}${i}`,
    endedAt: new Date(NOW - (from - ((from - to) * (i + 0.5)) / total) * DAY),
    failed: i < failed,
  }));
const measure = (sinceTotal: number, sinceFailed: number, shippedDays = 10) => {
  const tasks = [
    ...tasksOf("before", 300, 60, shippedDays + 30, shippedDays),
    ...tasksOf("since", sinceTotal, sinceFailed, shippedDays, 0),
  ];
  return measureAbility({
    tasks,
    refused: new Set(tasks.filter((task) => task.failed).map((task) => task.taskId)),
    shippedAt: new Date(NOW - shippedDays * DAY),
    days: 30,
    now: new Date(NOW),
  });
};

test("a shipped tool is measured on its refused requests before and since", () => {
  const worked = measure(100, 1);
  assert.equal(worked.verdict, "working");
  assert.equal(worked.before?.times, 60);
  assert.equal(worked.since?.times, 1);
  assert.equal(measure(100, 20).verdict, "same");
});

test("few days or few tasks since the shipment are no verdict", () => {
  assert.equal(measure(100, 0, 3).verdict, "early");
  const quiet = measure(4, 0);
  assert.equal(quiet.verdict, "early");
  assert.match(quiet.sentence, /A verdict needs \d+ tasks since, 4 so far\./);
});

test("its shipment names no stored insight: a missing ability has no row", () => {
  assert.equal(insightIdOf(model(read(refused(7)).inputs).open[0]!), null);
  assert.equal(
    insightIdOf({ issues: [{ id: "11111111-1111-4111-8111-111111111111" } as never] }),
    "11111111-1111-4111-8111-111111111111",
  );
});

test("a shipped tool moves from the open fixes to the applied ones", () => {
  const { inputs } = read(refused(7));
  const appliedAt = new Date(NOW - 10 * DAY).toISOString();
  const built = model([], [{ input: inputs[0]!, appliedAt, measured: measure(100, 1) }]);
  assert.equal(built.open.length, 0);
  const fix = built.measured?.[0];
  assert.equal(fix?.status, "applied");
  assert.ok(fix?.detail.source === "session" && fix.detail.measured?.verdict === "working");
});

test("the issue's Fix button opens the fix that Fixes lists", () => {
  const { rows, inputs } = read(refused(7));
  const { open } = model(inputs);
  const link = abilityFixLinks("p1", rows)[rows[0]!.id];
  assert.ok(link);
  assert.equal(findFix(open, link.fixId)?.title, link.title);
  assert.equal(issueFixLinks("p1", open)[rows[0]!.id]?.href, link.href);
});

test("no fix without a name to build, for a reader who may not see it, or for an old one", () => {
  for (const { rows, inputs } of [
    read(refused(7, false)),
    read(refused(7), false),
    read(refused(7, true, 45)),
  ]) {
    assert.equal(rows.length, 1);
    assert.deepEqual(inputs, []);
    assert.deepEqual(abilityFixLinks("p1", rows), {});
  }
});

test("a test proves a tool only when it did refused requests, clearly, and broke no good run", () => {
  assert.deepEqual(provenTest("better", TESTED), TESTED);
  for (const [verdict, over] of [
    ["same", {}],
    ["worse", {}],
    ["too-few", {}],
    ["better", { solved: 0 }],
    ["better", { broken: 1 }],
    // No good run was tried: nothing shows that the tool leaves the rest alone.
    ["better", { good: 0 }],
  ] as const)
    assert.equal(provenTest(verdict, { ...TESTED, ...over }), null, verdict);
  assert.equal(provenTest("better", null), null);
});

test("a proven test makes the fix tested, told in requests; one that broke a good run does not", () => {
  const fix = drafted({ test: TESTED });
  const measures = (over: object) =>
    testMeasures({
      tests: {},
      evals: {
        [fix.id]: {
          state: "done",
          verdict: "better",
          before: { passed: 5, total: 13, passRate: null, score: null },
          after: { passed: 12, total: 13, passRate: null, score: null },
          runs: 13,
          finishedAt: null,
          stale: false,
          newTool: { ...TESTED, ...over },
        },
      },
    });
  assert.deepEqual(measuredEffect(fix, "month", measures({})), {
    kind: "requests",
    solved: 7,
    refused: 8,
    good: 5,
  });
  assert.equal(isTested(fix, measures({ broken: 1 })), false);
  assert.equal(measuredEffect(fix), null, "without its test, nothing is claimed");
});
