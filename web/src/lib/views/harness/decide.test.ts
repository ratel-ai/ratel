import assert from "node:assert/strict";
import { test } from "node:test";
import { blockOf, type ChangeFacts, causeOf, dropText, fell, tally, weakPlace } from "./decide";

const levels = (recent: [number, number], normal: [number, number]) => ({
  recent: tally(...recent),
  normal: tally(...normal),
});

test("a drop is 5 points or more, more than chance, and of enough tasks", () => {
  assert.equal(fell(levels([200, 150], [800, 720])), "drop", "90% to 75%");
  assert.equal(fell(levels([1400, 1204], [5600, 5040])), null, "4 points, however sure");
  assert.equal(fell(levels([45, 38], [800, 720])), null, "6 points on 45 tasks is chance");
  assert.equal(fell(levels([20, 5], [800, 720])), null, "too few tasks");
});

test("a level below the floor counts with no normal level, and only beyond chance", () => {
  assert.equal(fell(levels([200, 130], [0, 0])), "floor");
  assert.equal(fell(levels([200, 130], [800, 520])), "floor", "it was always low");
  assert.equal(fell(levels([50, 39], [0, 0])), null, "78% of 50 tasks can be chance");
  assert.equal(fell(levels([200, 170], [0, 0])), null);
});

const topic = (key: string, runs: number, passed: number) => ({
  kind: "topic" as const,
  key,
  name: key,
  ...tally(runs, passed),
});
const tool = (key: string, runs: number, passed: number) => ({
  ...topic(key, runs, passed),
  kind: "tool" as const,
});

test("failures in one topic or one tool pick the playbook, and failures across topics the prompt", () => {
  const normal = {
    total: tally(400, 360),
    places: [topic("refunds", 100, 90), topic("orders", 200, 180), topic("other", 100, 90)],
  };
  const one = causeOf(
    {
      total: tally(200, 150),
      places: [topic("refunds", 50, 15), topic("orders", 100, 90), topic("other", 50, 45)],
    },
    normal,
  );
  assert.deepEqual([one.part, one.place?.key, one.failures], ["playbook", "refunds", 50]);
  const spread = causeOf(
    {
      total: tally(200, 140),
      places: [topic("refunds", 50, 35), topic("orders", 100, 70), topic("other", 50, 35)],
    },
    normal,
  );
  assert.deepEqual([spread.part, spread.place], ["prompt", null]);
  const inTool = causeOf(
    {
      total: tally(200, 150),
      places: [
        topic("refunds", 100, 75),
        topic("orders", 100, 75),
        tool("refund_order", 40, 0),
        tool("lookup_order", 200, 150),
      ],
    },
    normal,
  );
  assert.deepEqual([inTool.part, inTool.place?.key], ["playbook", "refund_order"]);
});

test("a topic that always fails more does not take the blame for a drop of the whole agent", () => {
  const normal = {
    total: tally(400, 300),
    places: [topic("hard", 100, 10), topic("easy", 300, 290)],
  };
  const now = {
    total: tally(200, 120),
    places: [topic("hard", 50, 5), topic("easy", 150, 115)],
  };
  assert.equal(causeOf(now, normal).part, "prompt");
});

test("many failures in one place count only when the place fails more than the rest", () => {
  const healthy = {
    total: tally(1000, 940),
    places: [topic("orders", 500, 470), topic("other", 500, 470)],
  };
  assert.equal(weakPlace(healthy), null, "30 failures at the usual rate");
  const weak = {
    total: tally(1000, 930),
    places: [topic("refunds", 100, 60), topic("other", 900, 870)],
  };
  assert.deepEqual([weakPlace(weak)?.key, weakPlace(weak)?.failures], ["refunds", 40]);
  const few = {
    total: tally(100, 81),
    places: [topic("refunds", 30, 11), topic("other", 70, 70)],
  };
  assert.equal(weakPlace(few), null, "19 failures");
});

test("tool errors, another model and other tools block a round", () => {
  const same: ChangeFacts = {
    toolErrors: levels([200, 196], [800, 784]),
    models: [{ model: "a", ...levels([200, 200], [800, 800]) }],
    tools: [{ tool: "lookup", ...levels([200, 200], [800, 800]) }],
    catalog: null,
  };
  assert.equal(blockOf(same), null);
  const errors = blockOf({ ...same, toolErrors: levels([200, 140], [800, 784]) });
  assert.equal(errors?.code, "tool_errors");
  assert.match(errors?.reason ?? "", /from 2% to 30% of the tasks/);
  const model = blockOf({
    ...same,
    models: [
      { model: "a", ...levels([200, 20], [800, 800]) },
      { model: "b", ...levels([200, 180], [800, 0]) },
    ],
  });
  assert.equal(model?.code, "model_changed");
  assert.match(model?.reason ?? "", /now runs more on b/);
  const tools = { ...same, catalog: { added: ["x"], removed: [], edited: ["y"] } };
  assert.match(blockOf(tools)?.reason ?? "", /added: x; edited: y/);
  const fresh = blockOf({
    ...same,
    tools: [...same.tools, { tool: "new_tool", ...levels([200, 60], [800, 0]) }],
  });
  assert.equal(fresh?.code, "tools_changed");
  // An agent that stops calling a tool is the drop itself, not its cause.
  const stopped = { tool: "lookup", ...levels([200, 0], [800, 800]) };
  assert.equal(blockOf({ ...same, tools: [stopped] }), null);
});

test("the words say what fell, the largest drop first, and what is only too low", () => {
  const rule = (name: string, recent: [number, number], normal: [number, number]) => ({
    id: name,
    name,
    ...levels(recent, normal),
  });
  const text = dropText([
    rule("Kind", [100, 75], [100, 95]),
    rule("Says the date", [100, 60], [100, 95]),
  ]);
  assert.equal(text, '"Says the date" fell from 95% to 60%, and 1 more rule fell.');
  // 57% to 50% on so few tasks is chance: the rule is only too low, and it did not fall.
  const low = rule("No limits", [42, 21], [126, 72]);
  assert.equal(
    dropText([low]),
    '"No limits" passes only 50% in the last 7 days, and Ratel wants 80%.',
  );
  assert.equal(
    dropText([low, rule("Kind", [100, 80], [100, 98])]),
    '"Kind" fell from 98% to 80%, and 1 more rule is too low.',
    "a real drop comes before a level that is only low",
  );
});
