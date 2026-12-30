import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import type { ChatModel, TextModel, TextRequest } from "@/lib/contracts/models";
import { type ModelContext, withProviders } from "@/lib/readings/models";
import { FEATURES, type FeatureRow, isFeature } from "@/lib/readings/models/features";
import { ModelHttpError } from "@/lib/readings/models/providers/http";
import { CHECKS, type CheckResult, draftBudgetAllows, runCheck, type Target } from "./checks";

/** The checks on canned answers: a good answer passes each, a bad one fails it, an error is told. */

const ENV = {
  MODEL_PROVIDER: "custom",
  MODEL_BASE_URL: "http://llm.test/v1",
  MODEL: "served-model",
  // The fix-draft job reserves a budget only for a priced Claude Sonnet.
  MODEL_FEATURE_EVAL_GATE_FIX_DRAFT: "claude-sonnet-5-5",
  DECISION_PROVIDER: "custom",
  DECISION_BASE_URL: "http://decide.test",
  DECISION_MODEL: "decider",
  DECISION_MIN_CONFIDENCE: "0.5",
};

const ANALYST = JSON.stringify({
  diagnosis: { headline: "Refunds are buried under invoices", points: ["Two misses"] },
  proposals: [
    {
      entryId: "refund_payment",
      searchableDescription:
        "Refund a payment: give the money back for a charge, or undo a double charge.",
      rationale: "Adds the words people use.",
      reasoning: "The misses ask for the money back.",
    },
  ],
});

/** What a model that serves every feature answers. */
const GOOD: Record<string, string> = {
  workflow_label:
    '{"name":"Close out a release","description":"Links the PR and tells the team.","icon":"rocket"}',
  intent_names:
    '{"names":[{"id":"c1","name":"Create a task"},{"id":"c2","name":"Refund an order"}]}',
  topics_names:
    '{"topics":[{"name":"Invoice payments","description":"Whether an invoice is paid.","groups":[1]},{"name":"Equipment rental","description":"Renting machines.","groups":[2]}]}',
  match_quality_analyst: ANALYST,
  eval_gate_fix_draft: ANALYST,
  prompt_edit_draft:
    '{"rationale":"It refunds twice.","edits":[{"find":"Be brief.","replace":"Be brief. Never refund twice."}]}',
  eval_gate_stand_in: '{"booking":"ABC123","seat":"14C"}',
  eval_gate_judge: '{"pass":true}',
  eval_gate_task_judge: '{"pass":true}',
  eval_gate_task_test_draft:
    '```json\n{"name":"Window seat request","ask":"Can I get a window seat on booking ABC123?","expected":{"tool":"change_seat","maxToolCalls":3,"maxSelfCorrections":0,"maxLatencyMs":null,"maxCostUsd":null},"criteria":"Finds the booking, then changes the seat."}\n```',
  session_issue_judge:
    '{"verdict":"real","problem":"The booking lookup fails.","cause":"The agent sends the reference in lower case.","check":"Does the agent send a lower-case reference?","fix":null,"evidence":[{"sessionId":"s1","eventId":"e2"}]}',
  harness_gepa_reflect: '{"edits":[{"find":"","replace":"Ask before you change a booking."}]}',
  harness_ace_reflect: '{"lessons":["Look up the booking reference first."]}',
  harness_ace_curate: '{"add":["Look up the booking reference first."]}',
  alert_draft:
    '{"name":"Error rate goes up","measure":"error_rate","aggregation":"rate","operator":"above","threshold":5,"windowMinutes":60}',
  scorer_draft:
    '{"name":"Refunds safely","criteria":"The agent confirms the order before a refund."}',
};

/** What a model that does not serve them answers. */
const BAD: Record<string, string> = {
  workflow_label: '{"name":""}',
  intent_names: '{"names":[{"id":"c1","name":"Create a task"}]}',
  topics_names: '{"topics":[]}',
  match_quality_analyst: '{"diagnosis":{"headline":"","points":[]},"proposals":[]}',
  eval_gate_fix_draft: '{"diagnosis":{"headline":"x","points":[]},"proposals":[]}',
  prompt_edit_draft: '{"rationale":"x","edits":[{"find":"absent","replace":"y"}]}',
  eval_gate_stand_in: " ",
  eval_gate_judge: '{"pass":false}',
  eval_gate_task_judge: '{"pass":false}',
  eval_gate_task_test_draft: "I cannot draft that.",
  session_issue_judge:
    '{"verdict":"real","problem":"p","cause":null,"check":"q","fix":null,"evidence":[{"sessionId":"s9","eventId":"e2"}]}',
  harness_gepa_reflect: '{"edits":[]}',
  harness_ace_reflect: '{"lessons":[]}',
  harness_ace_curate: '{"add":[]}',
  alert_draft: '{"name":"x","measure":"nothing"}',
  scorer_draft: '{"name":"x","criteria":""}',
};

function textModel(answers: Record<string, string>, context: ModelContext): TextModel {
  return {
    provider: "custom",
    model: context.model,
    async complete(_request: TextRequest) {
      const text = answers[context.feature] ?? "";
      return {
        text,
        usage: { inputTokens: 10, outputTokens: 5 },
        model: context.model,
        stop: "end",
      };
    },
  };
}

function chatModel(
  call: string,
  context: ModelContext,
  args: Record<string, unknown> = { reference: "ABC123" },
): ChatModel {
  return {
    provider: "custom",
    model: context.model,
    async next() {
      return {
        text: "",
        calls: [{ id: "c1", name: call, args }],
        raw: [],
        usage: { inputTokens: 10, outputTokens: 5 },
        model: context.model,
        stop: "end",
      };
    },
  };
}

/** A System One server that picks the option whose words the ask names, or the first one. */
function decisionServer(pick: "right" | "wrong", sure = 0.95): typeof fetch {
  const hints: Array<[RegExp, RegExp]> = [
    [/money back/i, /Refund a payment/],
    [/release/i, /release/i],
    [/delivery/i, /delivery/i],
    [/still wrong/i, /frustrated/],
  ];
  return (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const question = body.questions.tool;
    const keys = Object.keys(question.criteria);
    const state = JSON.stringify(body.state);
    const hint = hints.find(([ask]) => ask.test(state))?.[1];
    const right = keys.find((key) => hint?.test(question.criteria[key])) ?? keys[0];
    const chosen = pick === "right" ? right : keys.find((key) => key !== right);
    const probabilities = Object.fromEntries(
      keys.map((key) => [key, key === chosen ? sure : 0.01]),
    );
    return new Response(
      JSON.stringify({
        answers: { tool: { type: "choice", probabilities } },
        usage: { input_tokens: 40 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
}

async function runAll(
  answers: Record<string, string>,
  call: string,
  pick: "right" | "wrong",
): Promise<Map<string, CheckResult>> {
  const restore = withProviders({
    custom: {
      text: (context) => textModel(answers, context),
      chat: (context) => chatModel(call, context),
    },
  });
  try {
    const target: Target = {
      config: resolveConfig({ env: ENV }),
      environment: "production",
      fetch: decisionServer(pick),
    };
    const results = new Map<string, CheckResult>();
    for (const check of CHECKS) results.set(check.id, await runCheck(check, target));
    return results;
  } finally {
    restore();
  }
}

test("every feature that calls a model has a check, under its own feature name", () => {
  const ids = CHECKS.map((check) => check.id);
  // From the registry, so a new feature fails here until it has a check. Left out: the on-demand
  // check of Settings > Models (`check`) and `decision`, a choice with no surface of its own.
  const features = (FEATURES as readonly FeatureRow[]).filter(
    (row) => !row.check && row.id !== "decision",
  );
  assert.ok(features.length >= 15);
  for (const { id } of features) assert.ok(ids.includes(id), id);
  assert.equal(new Set(ids).size, ids.length);
  for (const check of CHECKS) assert.ok(isFeature(check.feature), check.feature);
});

test("a key the vendor refuses marks the vendor down; a bad answer does not", async () => {
  const restore = withProviders({
    custom: {
      text: (context) => ({
        provider: "custom",
        model: context.model,
        complete: async () => {
          throw new ModelHttpError(context.feature === "workflow_label" ? 401 : 404, "nope");
        },
      }),
    },
  });
  try {
    const target = {
      config: resolveConfig({ env: { ...ENV, MODEL_API_KEY: "k" } }),
      environment: "production",
    };
    const byId = (id: string) => {
      const check = CHECKS.find((candidate) => candidate.id === id);
      assert.ok(check);
      return check;
    };
    assert.equal((await runCheck(byId("workflow_label"), target)).vendorDown, true);
    // A 404 is the feature's model, not the vendor: the other checks still run.
    assert.equal((await runCheck(byId("intent_names"), target)).vendorDown, undefined);
  } finally {
    restore();
  }
  const bad = await runAll(BAD, "change_seat", "wrong");
  for (const [id, result] of bad) assert.equal(result.vendorDown, undefined, id);
});

test("a model that serves every feature passes every check, and each says what it read", async () => {
  const results = await runAll(GOOD, "find_booking", "right");
  // The one feature that runs on Claude only: another vendor is told so.
  assert.equal(results.get("mcp_eval_agent")?.refused, true);
  results.delete("mcp_eval_agent");
  for (const [id, result] of results) assert.equal(result.ok, true, `${id}: ${result.answer}`);
  assert.equal(results.get("workflow_label")?.answer, "Close out a release");
  assert.equal(results.get("intent_names")?.answer, "Create a task · Refund an order");
  assert.match(results.get("eval_gate_replay")?.answer ?? "", /find_booking/);
  assert.equal(results.get("eval_gate_task_test_draft")?.answer, "Window seat request");
  assert.match(results.get("topics_sentiment")?.answer ?? "", /^negative/);
  assert.match(results.get("workflow_decide")?.answer ?? "", /^wf-release/);
});

test("a model that does not serve them fails every check, with what went wrong", async () => {
  const results = await runAll(BAD, "change_seat", "wrong");
  for (const [id, result] of results) assert.equal(result.ok, false, `${id}: ${result.answer}`);
  assert.match(results.get("intent_names")?.answer ?? "", /named 1 of 2/);
  assert.match(results.get("eval_gate_replay")?.answer ?? "", /called change_seat/);
  assert.match(results.get("eval_gate_judge")?.answer ?? "", /fail, on a run that meets/);
  assert.match(results.get("topics_place")?.answer ?? "", /not t_delivery/);
});

test("a call that fails is told in the words of the error messages", async () => {
  const restore = withProviders({
    custom: {
      text: (context) => ({
        provider: "custom",
        model: context.model,
        complete: async () => {
          throw new ModelHttpError(401, "nope");
        },
      }),
    },
  });
  try {
    const check = CHECKS.find((candidate) => candidate.id === "workflow_label");
    assert.ok(check);
    const result = await runCheck(check, {
      config: resolveConfig({ env: { ...ENV, MODEL_API_KEY: "k" } }),
      environment: "production",
    });
    assert.equal(result.ok, false);
    assert.match(result.answer, /refused the key in MODEL_API_KEY \(401\)/);
    // The eval gate's own refusal still tells the vendor's error.
    const judge = CHECKS.find((candidate) => candidate.id === "eval_gate_judge");
    assert.ok(judge);
    const refused = await runCheck(judge, {
      config: resolveConfig({ env: { ...ENV, MODEL_API_KEY: "k" } }),
      environment: "production",
    });
    assert.match(refused.answer, /refused the key in MODEL_API_KEY \(401\)/);
  } finally {
    restore();
  }
});

test("a vendor with no model for a feature says so, and nothing is called", async () => {
  let called = false;
  const restore = withProviders({
    custom: {
      text: (context) => ({
        provider: "custom",
        model: context.model,
        complete: async () => {
          called = true;
          throw new Error("no call expected");
        },
      }),
    },
  });
  try {
    const check = CHECKS.find((candidate) => candidate.id === "topics_names");
    assert.ok(check);
    const result = await runCheck(check, {
      config: resolveConfig({ env: { MODEL_PROVIDER: "custom", MODEL_BASE_URL: "http://x/v1" } }),
      environment: "production",
    });
    assert.equal(result.ok, false);
    assert.match(result.answer, /no model for topics_names/);
    assert.equal(called, false);
  } finally {
    restore();
  }
});

test("a fix draft on a model its job refuses is told as refused, and nothing is called", async () => {
  let called = false;
  const restore = withProviders({
    custom: {
      text: (context) => ({
        ...textModel(GOOD, context),
        complete: async () => {
          called = true;
          throw new Error("no call expected");
        },
      }),
    },
  });
  try {
    const check = CHECKS.find((candidate) => candidate.id === "eval_gate_fix_draft");
    assert.ok(check);
    for (const model of ["gpt-6.2-sol", "anthropic/claude-sonnet-5.5"]) {
      const result = await runCheck(check, {
        config: resolveConfig({ env: { ...ENV, MODEL_FEATURE_EVAL_GATE_FIX_DRAFT: model } }),
        environment: "production",
      });
      assert.equal(result.ok, false, model);
      assert.equal(result.refused, true, model);
      assert.match(
        result.answer,
        new RegExp(`only for a priced Claude Sonnet model, not ${model}`),
      );
    }
    assert.equal(called, false);
  } finally {
    restore();
  }
});

test("the draft budget rule is the job's: a priced Claude Sonnet within the budget only", () => {
  assert.equal(draftBudgetAllows("claude-sonnet-5-5", "system", "user"), true);
  assert.equal(draftBudgetAllows("claude-opus-5-5", "system", "user"), false);
  assert.equal(draftBudgetAllows("gpt-6.2-sol", "system", "user"), false);
  assert.equal(draftBudgetAllows("claude-sonnet-5-5", "x".repeat(200_000), "user"), false);
});

test("a right decision below the confidence threshold fails: the feature stores the ask as unclear", async () => {
  const check = CHECKS.find((candidate) => candidate.id === "topics_sentiment");
  assert.ok(check);
  const result = await runCheck(check, {
    config: resolveConfig({ env: ENV }),
    environment: "production",
    fetch: decisionServer("right", 0.3),
  });
  assert.equal(result.ok, false);
  assert.match(result.answer, /^negative, but below the confidence threshold/);
});

test("a tool call to the right tool with the wrong arguments fails: the model read the schema, not the ask", async () => {
  const restore = withProviders({
    custom: {
      text: (context) => textModel(GOOD, context),
      chat: (context) =>
        chatModel("find_booking", context, {
          object: "ABC",
          type: "string",
          description: "The booking reference.",
        }),
    },
  });
  try {
    const check = CHECKS.find((candidate) => candidate.id === "eval_gate_replay");
    assert.ok(check);
    const result = await runCheck(check, {
      config: resolveConfig({ env: ENV }),
      environment: "production",
    });
    assert.equal(result.ok, false);
    assert.match(result.answer, /called find_booking without the reference ABC123/);
  } finally {
    restore();
  }
});
