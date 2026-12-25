import assert from "node:assert/strict";
import { test } from "node:test";
import {
  groupAbilities,
  missingAbilityRows,
  type RefusedTask,
} from "@/lib/views/health/missing-abilities/model";
import { issueFixLinks } from "@/lib/views/health/session-issues/fix-links";
import { insightIdOf } from "@/lib/views/lineage/loop-refs";
import { type AbilityFixes, abilityFixInputs, abilityFixLinks, solvedAsks } from "./ability-fixes";
import { measureAbility } from "./ability-measure";
import { buildFixes } from "./build";
import { isTested, measuredEffect } from "./review";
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
  assert.equal(fix.why, "In 7 tasks the agent replied that it cannot schedule inspections.");
  assert.equal(fix.evidence?.detail, "Seen in 7 sessions · 7 failed tasks");
  assert.match(fix.actions.copy?.text ?? "", /Give the agent a tool to schedule inspections/);
  assert.equal(fix.issues[0]?.sessions?.length, 5);
});

test("it can be archived, and says what it can gain without counting as tested", () => {
  const gain = { completion: { from: 0.9, to: 0.94 }, cost: null, coverage: null };
  const [input] = read(refused(7)).inputs;
  const fix = model([{ ...input!, gain }]).open[0]!;
  assert.equal(fix.actions.dismiss, true);
  assert.equal(fix.actions.markApplied, undefined);
  assert.deepEqual(fix.taskGain, gain);
  assert.equal(isTested(fix), false);
  assert.match(fix.actions.copy?.text ?? "", /Task completion up to 94% \(from 90%\)/);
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
  const text = drafted({ test: { before: 5, after: 12, total: 13 } }).actions.copy?.text ?? "";
  assert.match(
    text,
    /replayed 13 past runs\. The agent had failed 8 of them; with the tool 7 of those passed/,
  );
  assert.match(text, /the connection to the real system is not tested yet/);
});

test("the steps look for the real system first, and never fake it or make a real booking", () => {
  const text = drafted({ test: { before: 5, after: 12, total: 13 } }).actions.copy?.text ?? "";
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
    result: (i < failed ? "not_completed" : "completed") as "not_completed" | "completed",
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

test("a shipped tool is measured on its failed tasks before and since", () => {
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

test("the asks a test solved: of the runs that failed without the tool", () => {
  assert.deepEqual(solvedAsks({ before: 5, after: 12, total: 13 }), { solved: 7, of: 8 });
  assert.equal(solvedAsks({ before: 5, after: 5, total: 13 }), null);
  assert.equal(solvedAsks({ before: 13, after: 13, total: 13 }), null);
});

test("a tested tool's effect is in tasks, not in passes", () => {
  const gain = {
    completion: { from: 0.9, to: 0.93 },
    cost: { from: 0.02, to: 0.019 },
    coverage: 1,
    tested: { solved: 7, of: 8 },
  };
  const fix = drafted({ gain });
  const measures = new Map([
    [fix.id, { kind: "eval" as const, verdict: "better", before: 5, after: 12, total: 13 }],
  ]);
  assert.deepEqual(measuredEffect(fix, "month", measures), { kind: "tasks", gain });
  assert.equal(measuredEffect(fix), null, "without its test, nothing is claimed");
});
