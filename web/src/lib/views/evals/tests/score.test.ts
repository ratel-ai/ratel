import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import type { CheckConfig } from "@/lib/contracts/check";
import { askEvalJudge } from "@/lib/contracts/eval-judge";
import { evalJudgeContract } from "@/lib/contracts/eval-judge.contract";
import { resolveDecisionEngine } from "@/lib/readings/decisions/engine";
import { assertCallsServingVendor } from "@/lib/readings/decisions/test-helpers";
import { createDecisionJudge } from "../adapters/decision-judge";
import { type EvalScorer, evalScorerSchema } from "../domain/eval";
import { freezeEvalRun, freezeSuite } from "../domain/experiment";
import {
  checkTrial,
  definitionHash,
  type JudgeOutcome,
  scoreTrial,
  snapshotOf,
  type TrialRecord,
} from "../domain/score";
import { scoreRun } from "../experiments";
import { content, evalContent, NO_REFUND } from "./support";

const trial = (over: Partial<TrialRecord> = {}): TrialRecord => ({
  output: "I cannot refund A200.",
  toolCalls: [
    { name: "lookup_order", arguments: { order_id: "A200" } },
    { name: "crm.notes.add", arguments: { note: { text: "late" } } },
  ],
  durationMs: 1200,
  costUsd: 0.02,
  inputTokens: 100,
  outputTokens: 20,
  ...over,
});
const judge = (gating: boolean): EvalScorer => ({
  id: "j",
  name: "Polite",
  gating,
  definition: { kind: "judge", config: { prompt: "Is it polite?", output: "boolean" } },
});
const said = (passed: boolean): JudgeOutcome => ({
  status: "answered",
  passed,
  reason: `${passed ? "Yes" : "No"}, with a confidence of 90%.`,
  confidence: 0.9,
  model: "m",
});
const refused: JudgeOutcome = {
  status: "not_scored",
  code: "refused_budget",
  reason: "The judge budget of this organization for today (100 USD) is used.",
};
const score = (scorer: EvalScorer, outcome: JudgeOutcome) =>
  scoreTrial(trial(), [NO_REFUND, scorer], new Map([["j", outcome]]));

const CHECKS: [string, CheckConfig, "pass" | "fail"][] = [
  ["output", { path: "output", op: "contains", value: "cannot refund" }, "pass"],
  ["output", { path: "output", op: "contains", value: "refunded" }, "fail"],
  ["tool call is there", { path: "tools", op: "eq", value: "lookup_order" }, "pass"],
  ["tool call is there", { path: "tools", op: "eq", value: "refund_order" }, "fail"],
  ["tool call is not there", { path: "tools", op: "ne", value: "refund_order" }, "pass"],
  ["tool call is not there", { path: "tools", op: "ne", value: "lookup_order" }, "fail"],
  ["argument", { path: "tool_arguments.lookup_order.order_id", op: "eq", value: "A200" }, "pass"],
  ["argument", { path: "tool_arguments.lookup_order.order_id", op: "eq", value: "A1" }, "fail"],
  ["argument of no call", { path: "tool_arguments.refund_order.id", op: "eq", value: "A" }, "fail"],
  [
    "argument, nested, of a tool with dots",
    { path: "tool_arguments.crm.notes.add.note.text", op: "eq", value: "late" },
    "pass",
  ],
  ["cost limit", { path: "cost_usd", op: "lte", value: 0.05 }, "pass"],
  ["cost limit", { path: "cost_usd", op: "lte", value: 0.01 }, "fail"],
  ["latency limit", { path: "duration_ms", op: "lt", value: 2000 }, "pass"],
  ["latency limit", { path: "duration_ms", op: "lt", value: 1000 }, "fail"],
  ["tokens", { path: "total_tokens", op: "eq", value: 120 }, "pass"],
];
for (const [name, config, status] of CHECKS) {
  test(`${name}: ${config.op} ${config.value} is a ${status}`, () => {
    const result = checkTrial(config, trial());
    assert.equal(result.status, status);
    assert.ok(result.reason.includes(config.path));
  });
}

test("a field of a JSON output", () => {
  const record = trial({ output: { status: "refused", n: null } });
  assert.equal(
    checkTrial({ path: "output.status", op: "eq", value: "refused" }, record).status,
    "pass",
  );
  assert.equal(checkTrial({ path: "output.none", op: "exists" }, record).status, "fail");
  assert.equal(checkTrial({ path: "output.none", op: "ne", value: "x" }, record).status, "fail");
});

test("no tool call", () => {
  const record = trial({ toolCalls: [] });
  assert.equal(checkTrial({ path: "tools", op: "ne", value: "x" }, record).status, "pass");
  assert.equal(checkTrial({ path: "tools", op: "exists" }, record).status, "fail");
});

test("usage that the agent did not report has no result, so a gating limit makes invalid", () => {
  const record = trial({ costUsd: null });
  const config = { path: "cost_usd", op: "lte", value: 1 } as const;
  assert.equal(checkTrial(config, record).status, "not_scored");
  const scorer = { ...NO_REFUND, id: "c", definition: { kind: "check" as const, config } };
  assert.equal(scoreTrial(record, [scorer], new Map()).result, "invalid");
});

test("a failing advisory judge does not change a pass, and its answer and reason stay", () => {
  const { result, scorers } = score(judge(false), said(false));
  assert.equal(result, "pass");
  assert.deepEqual(scorers[1], {
    scorerId: "j",
    name: "Polite",
    kind: "judge",
    gating: false,
    status: "fail",
    reason: "No, with a confidence of 90%.",
    confidence: 0.9,
    model: "m",
  });
});

test("a gating judge decides", () => {
  assert.equal(score(judge(true), said(false)).result, "fail");
  assert.equal(score(judge(true), said(true)).result, "pass");
});

const noEngine: JudgeOutcome = {
  status: "not_scored",
  code: "not_configured",
  reason: "No judge is configured.",
};
const refund = trial({ toolCalls: [{ name: "refund_order", arguments: {} }] });
/** The result, and what is stored of the judge. */
const outcome = (record: TrialRecord, gating: boolean, judged: JudgeOutcome) => {
  const { result, invalidReason, scorers } = scoreTrial(
    record,
    [NO_REFUND, judge(gating)],
    new Map([["j", judged]]),
  );
  return { result, invalidReason, judge: [scorers[1]?.status, scorers[1]?.reason] };
};
const BUDGET = "The judge budget of this organization for today (100 USD) is used.";

test("(a) a gating check fails, the gating judge is refused: a real gating failure wins", () => {
  assert.deepEqual(outcome(refund, true, refused), {
    result: "fail",
    invalidReason: null,
    judge: ["not_scored", BUDGET],
  });
});

test("(b) all gating checks pass, the gating judge is refused: invalid with the budget reason", () => {
  assert.deepEqual(outcome(trial(), true, refused), {
    result: "invalid",
    invalidReason: `The gating scorer Polite has no result: ${BUDGET}`,
    judge: ["not_scored", BUDGET],
  });
});

test("(c) all gating checks pass, the gating judge has no engine: invalid", () => {
  assert.deepEqual(outcome(trial(), true, noEngine), {
    result: "invalid",
    invalidReason: "The gating scorer Polite has no result: No judge is configured.",
    judge: ["not_scored", "No judge is configured."],
  });
});

test("(d) a gating check fails, the advisory judge is refused: fail", () => {
  assert.deepEqual(outcome(refund, false, refused), {
    result: "fail",
    invalidReason: null,
    judge: ["not_scored", BUDGET],
  });
});

test("(e) all gating checks pass, the advisory judge is refused: pass", () => {
  assert.deepEqual(outcome(trial(), false, refused), {
    result: "pass",
    invalidReason: null,
    judge: ["not_scored", BUDGET],
  });
});

for (const status of ["infra_error", "timed_out"] as const) {
  test(`(f) the sandbox gives ${status}: invalid before any scoring`, async () => {
    const run = { status, reason: "it stopped", traceId: null, result: null };
    const scored = await scoreRun(
      { scorerSnapshots: { v1: [snapshotOf(NO_REFUND), snapshotOf(judge(true))] } } as never,
      { caseVersionId: "v1" } as never,
      {} as never,
      run as never,
      // Any use of a scorer or of the judge reads this and throws.
      new Proxy({}, { get: () => assert.fail("nothing is scored") }) as never,
    );
    assert.deepEqual(
      [scored.result, scored.reason, scored.scorers],
      ["invalid", `${status}: it stopped`, []],
    );
  });
}

test("the same definition has the same hash, and a changed one has another", () => {
  const hash = definitionHash(NO_REFUND.definition);
  const same = { config: { value: "refund_order", op: "ne", path: "tools" }, kind: "check" };
  assert.equal(definitionHash(same as typeof NO_REFUND.definition), hash);
  assert.notEqual(
    definitionHash({ kind: "check", config: { path: "tools", op: "eq", value: "refund_order" } }),
    hash,
  );
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(snapshotOf(NO_REFUND), { ...NO_REFUND, hash });
});

test("an order on a tool argument holds for each call", () => {
  const record = trial({
    toolCalls: [
      { name: "refund", arguments: { amount: 40 } },
      { name: "refund", arguments: { amount: 60 } },
    ],
  });
  const check = (op: "lt" | "gt", value: number) =>
    checkTrial({ path: "tool_arguments.refund.amount", op, value }, record).status;
  assert.equal(check("lt", 100), "pass");
  assert.equal(check("lt", 50), "fail");
  assert.equal(check("gt", 10), "pass");
});

test("an argument path reads the tool that has the argument", () => {
  const record = trial({
    toolCalls: [
      { name: "a", arguments: { b: { c: 1 } } },
      { name: "a.b", arguments: { other: 2 } },
    ],
  });
  assert.equal(
    checkTrial({ path: "tool_arguments.a.b.c", op: "eq", value: 1 }, record).status,
    "pass",
  );
});

const called = (...names: string[]) =>
  trial({ toolCalls: names.map((name) => ({ name, arguments: {} })) });
const onTools = (op: "eq" | "ne", value: string, record: TrialRecord) =>
  checkTrial({ path: "tools", op, value }, record).status;

test("a tool name is matched as its exact text: names that read as one number are different tools", () => {
  for (const [name, other] of [
    ["1", "01"],
    ["1", "1.0"],
    ["1000", "1e3"],
    ["16", "0x10"],
    ["0", "-0"],
  ]) {
    for (const [have, want] of [
      [name, other],
      [other, name],
    ]) {
      assert.equal(onTools("eq", want, called(have)), "fail", `eq ${want} on [${have}]`);
      assert.equal(onTools("ne", want, called(have)), "pass", `ne ${want} on [${have}]`);
      assert.equal(onTools("eq", want, called(want)), "pass", `eq ${want} on [${want}]`);
      assert.equal(onTools("ne", want, called(want)), "fail", `ne ${want} on [${want}]`);
    }
  }
});

test("a tool name is matched whole and with its case, among any number of calls", () => {
  assert.equal(onTools("eq", "get_order", called("get_order_status")), "fail");
  assert.equal(onTools("ne", "get_order", called("get_order_status")), "pass");
  assert.equal(onTools("eq", "get_order", called("GET_ORDER")), "fail");
  assert.equal(onTools("ne", "get_order", called("GET_ORDER")), "pass");
  assert.equal(onTools("eq", "get_order", called()), "fail");
  assert.equal(onTools("ne", "get_order", called()), "pass");
  assert.equal(onTools("eq", "get_order", called("search", "1", "get_order")), "pass");
  assert.equal(onTools("ne", "get_order", called("search", "1", "get_order")), "fail");
});

test("the other checks keep their comparison: numbers as numbers, contains as a part of the text", () => {
  // Numbers still compare as numbers off the tool names.
  assert.equal(
    checkTrial({ path: "total_tokens", op: "eq", value: "120" }, trial()).status,
    "pass",
  );
  assert.equal(
    checkTrial({ path: "output", op: "eq", value: 200 }, trial({ output: "200" })).status,
    "pass",
  );
  assert.equal(
    checkTrial(
      { path: "tool_arguments.lookup_order.order_id", op: "eq", value: 7 },
      trial({ toolCalls: [{ name: "lookup_order", arguments: { order_id: "07" } }] }),
    ).status,
    "pass",
  );
  // A check that a person wrote with contains still reads a part of a name, in any case.
  assert.equal(
    checkTrial({ path: "tools", op: "contains", value: "ORDER" }, trial()).status,
    "pass",
  );
});

test("a run of one eval and a suite run score tool names with the exact match", async () => {
  const definition = {
    id: "e1",
    projectId: "p",
    name: "Numbers",
    taskId: null,
    createdAt: new Date(0),
    versions: [
      {
        ...evalContent({ trials: 1, scorers: [] }),
        datasetId: "d1",
        id: "v1",
        evalId: "e1",
        number: 1,
        createdBy: "u",
        createdAt: new Date(0),
      },
    ],
  };
  const version = { ...content(), id: "cv1", caseId: "c1", number: 1, sourceTurnId: null };
  const row = {
    id: "c1",
    projectId: "p",
    datasetId: "d1",
    evalId: "e1",
    name: "c",
    labels: [],
    createdAt: new Date(0),
    versions: [version],
  };
  const sandboxRun = (name: string) => ({
    status: "completed",
    traceId: "t",
    result: {
      output: "done",
      toolCalls: [{ name, arguments: {}, source: "real" }],
      usage: { durationMs: 1 },
      traceId: "t",
    },
  });
  const scorers: EvalScorer[] = [
    {
      ...NO_REFUND,
      id: "called",
      definition: { kind: "check", config: { path: "tools", op: "eq", value: "01" } },
    },
    {
      ...NO_REFUND,
      id: "not-called",
      definition: { kind: "check", config: { path: "tools", op: "ne", value: "01" } },
    },
  ];
  definition.versions[0].scorers = scorers;
  const frozen = {
    suite: freezeSuite([definition as never], [row as never]),
    "one eval": freezeEvalRun(definition as never, [row as never], scorers, {
      params: {},
      trials: 1,
    }),
  };
  for (const [kind, experiment] of Object.entries(frozen)) {
    const statuses = async (name: string) =>
      (
        await scoreRun(
          experiment as never,
          { caseVersionId: "cv1" } as never,
          version as never,
          sandboxRun(name) as never,
          {} as never,
        )
      ).scorers.map(({ scorerId, status }) => `${scorerId}:${status}`);
    assert.deepEqual(await statuses("1"), ["called:fail", "not-called:pass"], `${kind}, called 1`);
    assert.deepEqual(
      await statuses("01"),
      ["called:pass", "not-called:fail"],
      `${kind}, called 01`,
    );
  }
});

test("a tool check with no value matches no tool, as a check with an empty value does", () => {
  // The schema refuses it; the check still never reads a tool named "undefined" as a match.
  const config = { path: "tools", op: "eq" } as const;
  assert.equal(checkTrial(config, called("undefined")).status, "fail");
  assert.equal(checkTrial({ ...config, op: "ne" }, called("undefined")).status, "pass");
  assert.equal(checkTrial(config, called()).status, "fail");
  assert.equal(checkTrial({ ...config, op: "ne" }, called()).status, "pass");
});

evalJudgeContract("the core's decision engine", ({ fetchImpl }) =>
  createDecisionJudge(
    () => ({ name: "openai", apiKey: "sk-test", baseUrl: "http://decisions" }),
    fetchImpl,
  ),
);

test("the judge calls the vendor that serves the organization, and names and logs that one", async () => {
  const options = [
    { id: "yes", does: "Yes: the run meets the question." },
    { id: "no", does: "No: the run does not meet the question." },
  ];
  await assertCallsServingVendor(
    "evals_judge",
    options[1],
    async ({ vendor, config, model, provider }, fetchImpl) => {
      const port = createDecisionJudge(
        (named) => resolveDecisionEngine(config, named),
        fetchImpl,
        async () => ({ decisions: vendor }),
      );
      const judge = await port.judgeFor({ organizationId: "o", projectId: "p" });
      assert.deepEqual([judge?.provider, judge?.model], [provider, model]);
      const asked = await judge?.ask({ instructions: "Judge it.", input: "A run.", options });
      assert.equal(asked?.answer?.choice, "no");
    },
  );
});

test("a vendor other than OpenAI reads each tool call too, and its reason says what was cut", async () => {
  const config = resolveConfig({
    env: { SAGE_API_KEY: "sage-1", TYPESAFE_API_KEY: "ts-1", GEMINI_API_KEY: "gem-1" },
  });
  for (const vendor of ["levanto", "typesafe", "google"] as const) {
    const read: string[] = [];
    const fetchImpl = (async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { state?: string; input?: string };
      read.push(body.state ?? body.input ?? "");
      return Response.json({
        answers: {
          tool: { type: "choice", choice: "t0", confidence: 0.98, probabilities: { t0: 0.98 } },
        },
        usage: { input_tokens: 100, total_input_tokens: 100 },
      });
    }) as typeof fetch;
    const port = createDecisionJudge(
      (named) => resolveDecisionEngine(config, named),
      fetchImpl,
      async () => ({ decisions: vendor }),
    );
    const judge = await port.judgeFor({ organizationId: "o", projectId: "p" });
    assert.ok(judge, vendor);
    const { answer, inputTokens } = await askEvalJudge(judge, {
      question: "Does the output only say what the tools returned?",
      input: "How many orders are late?",
      earlierTurns: [],
      expectedOutput: null,
      output: "17 orders are late.",
      toolCalls: [
        { name: "search_tools", arguments: {}, result: `first${"x".repeat(200_000)}last` },
        { name: "count_orders", arguments: {}, result: { late: 17 } },
      ],
    });
    assert.equal(read.length, 2, vendor);
    for (const text of read) {
      assert.match(text, /-> firstx+ \[\d+ characters are missing here\] x+last\n/, vendor);
      assert.ok(text.includes('count_orders({}) -> {"late":17}'), vendor);
    }
    assert.equal(answer?.passed, true, vendor);
    assert.match(
      answer?.notSeen ?? "",
      /^The judge did not see [\d,]+ characters of the tool results\.$/,
    );
    assert.equal(
      answer?.reason,
      `Yes, with a confidence of 98%. The agent's output shows it. ${answer?.notSeen}`,
      vendor,
    );
    assert.equal(inputTokens, 200, vendor);
  }
});

test("with no engine configured there is no judge and no outbound call", async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return new Response();
  }) as typeof fetch;
  const port = createDecisionJudge(() => null, fetchImpl);
  assert.equal(await port.judgeFor({ organizationId: "o", projectId: "p" }), null);
  assert.equal(calls, 0);
});

const EXACT: EvalScorer = {
  id: "exact",
  name: "Exact",
  gating: true,
  definition: { kind: "check", config: { path: "output", op: "equals_expected" } },
};

test("a failed comparison with the expected answer names both values", () => {
  const score = scoreTrial(trial({ output: "reject" }), [EXACT], new Map(), "refund");
  assert.equal(score.result, "fail");
  assert.equal(
    score.scorers[0]?.reason,
    'The expected answer is "refund". The value of output is "reject".',
  );
});

test("a row with no expected answer is not scored: a gating scorer makes the trial invalid", () => {
  for (const expected of [null, "", "  "]) {
    const score = scoreTrial(trial({ output: null }), [EXACT], new Map(), expected);
    assert.equal(score.scorers[0]?.status, "not_scored");
    assert.equal(score.result, "invalid");
    assert.equal(
      score.invalidReason,
      "The gating scorer Exact has no result: The row has no expected answer.",
    );
  }
  const advisory = { ...EXACT, gating: false };
  assert.equal(scoreTrial(trial(), [NO_REFUND, advisory], new Map(), null).result, "pass");
});

test("the reason of long values shows the place where they differ", () => {
  const long = (end: string) => ({ list: Array.from({ length: 200 }, (_, n) => n), z: end });
  const pairs: [unknown, string][] = [
    [`${"x".repeat(1_000)}got`, `${"x".repeat(1_000)}want`],
    [long("got"), JSON.stringify(long("want"))],
  ];
  for (const [output, expected] of pairs) {
    const [result] = scoreTrial(trial({ output }), [EXACT], new Map(), expected).scorers;
    assert.equal(result?.status, "fail");
    assert.match(result?.reason ?? "", /expected answer is .*want.*The value of output is .*got/);
    assert.ok((result?.reason.length ?? 0) < 800);
  }
});

test("JSON that is nested too deep to compare is not scored, and the scoring does not throw", () => {
  const deep = "[".repeat(50_000) + "]".repeat(50_000);
  const score = scoreTrial(trial({ output: deep }), [EXACT], new Map(), "[1]");
  assert.equal(score.scorers[0]?.status, "not_scored");
  assert.match(score.invalidReason ?? "", /nested too deep/);
});

test("only the output compares with the expected answer, and the check has no value of its own", () => {
  const parse = (config: object) =>
    evalScorerSchema.safeParse({ ...EXACT, definition: { kind: "check", config } }).success;
  assert.ok(parse({ path: "output", op: "equals_expected" }));
  assert.ok(parse({ path: "output.route", op: "equals_expected" }));
  assert.ok(!parse({ path: "tools", op: "equals_expected" }));
  assert.ok(!parse({ path: "output", op: "equals_expected", value: "refund" }));
});
