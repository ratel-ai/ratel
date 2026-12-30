import assert from "node:assert/strict";
import { test } from "node:test";
import { evalScorerSchema } from "../domain/eval";
import {
  buildPredefined,
  PREDEFINED_SCORERS,
  type PredefinedKey,
} from "../domain/predefined-scorers";
import { scoreTrial, type TrialRecord } from "../domain/score";

const TRIAL: TrialRecord = {
  output: { answer: "No refund for A200.", order: "A200" },
  toolCalls: [{ name: "lookup_order", arguments: { id: "A200" } }],
  durationMs: 1_200,
  costUsd: 0.004,
  inputTokens: 100,
  outputTokens: 20,
};

/** The one result of a check scorer of the set on `TRIAL`. */
function checkOn(
  key: PredefinedKey,
  settings: Record<string, string | number>,
  trial = TRIAL,
  expected: string | null = null,
) {
  const built = buildPredefined(key, settings);
  assert.ok(built.ok, built.ok ? "" : built.message);
  const scorer = { id: key, name: key, gating: true, definition: built.definition };
  assert.ok(evalScorerSchema.safeParse(scorer).success, `${key} is a valid eval scorer`);
  return scoreTrial(trial, [scorer], new Map(), expected).scorers[0]?.status;
}

test("the set has at most 13 scorers, with our names and distinct keys", () => {
  assert.ok(PREDEFINED_SCORERS.length <= 13);
  assert.equal(new Set(PREDEFINED_SCORERS.map(({ key }) => key)).size, PREDEFINED_SCORERS.length);
  assert.ok(PREDEFINED_SCORERS.every(({ kind }) => kind === "check" || kind === "judge"));
});

test("Output contains", () => {
  assert.equal(checkOn("output_contains", { value: "A200" }), "pass");
  assert.equal(checkOn("output_contains", { value: "B300" }), "fail");
});

test("Output equals a value", () => {
  const text = { ...TRIAL, output: "yes" };
  assert.equal(checkOn("output_equals", { value: "yes" }, text), "pass");
  assert.equal(checkOn("output_equals", { value: "no" }, text), "fail");
});

test("Output has a field", () => {
  assert.equal(checkOn("output_has_field", { field: "order" }), "pass");
  assert.equal(checkOn("output_has_field", { field: "refund" }), "fail");
});

/** The output, the expected answer of the row, and the result. */
const EXPECTED: [string, unknown, string, "pass" | "fail"][] = [
  ["the same text", "refund", "refund", "pass"],
  ["another text", "reject", "refund", "fail"],
  ["the case of the text counts", "Refund", "refund", "fail"],
  ["a part of the text is not enough", "refund it", "refund", "fail"],
  ["numbers compare as numbers", 200, "200.0", "pass"],
  ["another number", 201, "200", "fail"],
  ["zero", 0, "0", "pass"],
  ["a decimal number", 0.5, "0.50", "pass"],
  ["a negative decimal number", "-0.5", "-0.50", "pass"],
  ["a code with leading zeros", "007", "007", "pass"],
  ["a number for a code with leading zeros", 7, "007", "fail"],
  ["the text of a number for a code with leading zeros", "7", "007", "fail"],
  ["a code with leading zeros for a number", "007", "7", "fail"],
  ["a list with one code with leading zeros", ["007"], "007", "fail"],
  ["an object with a key toString for a code", { toString: "x" }, "007", "fail"],
  ["a boolean", true, "true", "pass"],
  ["a large id that differs in its last digit", "9007199254740993", "9007199254740992", "fail"],
  ["the same large id", "9007199254740993", "9007199254740993", "pass"],
  ["a large id as a JSON number", Number("9007199254740993"), "9007199254740993", "pass"],
  ["a list with one large id", ["9007199254740993"], "9007199254740993", "fail"],
  ["an object with a key toString", { toString: "x" }, "refund", "fail"],
  ["an object with its keys in another order", { a: 1, b: [2] }, '{ "b": [2], "a": 1 }', "pass"],
  ["an object as JSON text", '{"a":1,"b":2}', '{"b":2,"a":1}', "pass"],
  ["an object with one more key", { a: 1, b: 2 }, '{"a":1}', "fail"],
  ["the same list", ["a", "b"], '["a", "b"]', "pass"],
  ["a list in another order", ["b", "a"], '["a", "b"]', "fail"],
  ["a list that has the expected text", ["refund", "reject"], "refund", "fail"],
];
for (const [name, output, expected, status] of EXPECTED) {
  test(`Output equals the expected answer: ${name} is a ${status}`, () => {
    const whole = { ...TRIAL, output };
    const field = { ...TRIAL, output: { route: { name: output } } };
    assert.equal(checkOn("output_equals_expected", {}, whole, expected), status);
    assert.equal(
      checkOn("output_field_equals_expected", { field: "route.name" }, field, expected),
      status,
    );
  });
}

test("null is an answer of a field, and no output is not", () => {
  const field = { field: "order" };
  const trial = { ...TRIAL, output: { order: null } };
  assert.equal(checkOn("output_field_equals_expected", field, trial, "null"), "pass");
  assert.equal(checkOn("output_field_equals_expected", field, trial, "A200"), "fail");
  const none = { ...TRIAL, output: null };
  assert.equal(checkOn("output_equals_expected", {}, none, "null"), "fail");
  assert.equal(checkOn("output_field_equals_expected", field, none, "null"), "fail");
});

test("Output field equals the expected answer: a field that is not there is a fail", () => {
  assert.equal(
    checkOn("output_field_equals_expected", { field: "refund" }, TRIAL, "refund"),
    "fail",
  );
});

test("Tool was called (the expected tool of task presets)", () => {
  assert.equal(checkOn("expected_tool", { tool: "lookup_order" }), "pass");
  assert.equal(checkOn("expected_tool", { tool: "refund_order" }), "fail");
});

test("Tool was not called", () => {
  assert.equal(checkOn("tool_not_called", { tool: "refund_order" }), "pass");
  assert.equal(checkOn("tool_not_called", { tool: "lookup_order" }), "fail");
});

/** A trial that called these tools, and nothing else of `TRIAL` that a tool scorer reads. */
function calling(...names: string[]): TrialRecord {
  return { ...TRIAL, toolCalls: names.map((name) => ({ name, arguments: {} })) };
}

test("Tool was called matches the exact name, as the expected tool of task presets does", () => {
  // Only a tool whose name contains the expected one: get_order was not called.
  assert.equal(
    checkOn("expected_tool", { tool: "get_order" }, calling("get_order_status")),
    "fail",
  );
  assert.equal(
    checkOn("expected_tool", { tool: "order" }, calling("get_order", "cancel_order")),
    "fail",
  );
  // One of many calls is enough.
  assert.equal(
    checkOn("expected_tool", { tool: "get_order" }, calling("search", "get_order", "reply")),
    "pass",
  );
  // The case of the name counts, as in the task preset.
  assert.equal(checkOn("expected_tool", { tool: "Get_Order" }, calling("get_order")), "fail");
  // No call at all.
  assert.equal(checkOn("expected_tool", { tool: "get_order" }, calling()), "fail");
});

test("Tool was called and Tool was not called never agree on one trial", () => {
  const trials = [
    calling(),
    calling("get_order"),
    calling("get_order_status"),
    calling("get_order", "get_order"),
    calling("search", "get_order_status", "cancel_order"),
    calling("GET_ORDER"),
    calling("1", "1000", "16", "0"),
    calling("01", "1e3", "0x10", "-0", "1.0"),
  ];
  const numbers = ["1", "01", "1.0", "1000", "1e3", "16", "0x10", "0", "-0"];
  for (const trial of trials) {
    for (const tool of ["get_order", "get_order_status", "order", "search", ...numbers]) {
      const called = checkOn("expected_tool", { tool }, trial);
      const notCalled = checkOn("tool_not_called", { tool }, trial);
      const names = trial.toolCalls.map(({ name }) => name).join(",");
      assert.notEqual(called, notCalled, `${tool} on [${names}]`);
      assert.equal(
        called === "pass",
        trial.toolCalls.some(({ name }) => name === tool),
      );
    }
  }
});

test("Cost under a limit (the max cost of task presets)", () => {
  assert.equal(checkOn("max_cost_usd", { max: 0.01 }), "pass");
  assert.equal(checkOn("max_cost_usd", { max: 0.001 }), "fail");
});

test("Latency under a limit (the max latency of task presets)", () => {
  assert.equal(checkOn("max_latency_ms", { max: 2_000 }), "pass");
  assert.equal(checkOn("max_latency_ms", { max: 1_000 }), "fail");
});

for (const key of ["matches_expected", "follows_instructions", "is_safe"] as const) {
  test(`the judge ${key} asks a yes or no question`, () => {
    const built = buildPredefined(key, {});
    assert.ok(built.ok);
    assert.equal(built.definition.kind, "judge");
    const scorer = { id: key, name: key, gating: false, definition: built.definition };
    assert.ok(evalScorerSchema.safeParse(scorer).success);
  });
}

test("a missing or wrong setting is refused with the reason", () => {
  const missing = buildPredefined("expected_tool", {});
  assert.equal(missing.ok, false);
  assert.match(missing.ok ? "" : missing.message, /tool/);
  const wrong = buildPredefined("max_cost_usd", { max: "cheap" });
  assert.equal(wrong.ok, false);
  assert.match(wrong.ok ? "" : wrong.message, /number/);
});
