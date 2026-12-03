import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeSimulatorModel } from "@/lib/contracts/simulator-model.fake";
import type { UsageSubject } from "@/lib/contracts/usage-limits";
import { fakeSimulateDeps, inMemorySimulatorStore, inMemorySpend } from "./fakes";
import type { ToolSimulator } from "./ports";
import { MAX_EXAMPLES, SIMULATE_FEATURE, simulateToolCall } from "./simulate";

const SUBJECT: UsageSubject = { organizationId: "org-1", projectId: "p1" };

const LOOKUP: ToolSimulator = {
  id: "sim-1",
  projectId: "p1",
  codeAgentId: "agent-1",
  toolName: "lookup_order",
  schema: { type: "object", properties: { orderId: { type: "string" } } },
  description: "Finds an order by id.",
  notes: "Orders that start with X are cancelled.",
  source: "recorded",
};

const recorded = (orderId: string, status: string) => ({
  args: { orderId },
  result: { orderId, status },
});

test("an exact recorded call answers with its result and no model call", async () => {
  const model = createFakeSimulatorModel();
  const deps = fakeSimulateDeps({
    store: inMemorySimulatorStore([LOOKUP], {
      "sim-1": [recorded("A1", "shipped"), recorded("A2", "pending")],
    }),
    model,
  });
  const answer = await simulateToolCall(
    SUBJECT,
    { tool: "lookup_order", args: { orderId: "A2" } },
    deps,
  );
  assert.deepEqual(answer, {
    ok: true,
    result: { orderId: "A2", status: "pending" },
    source: "recorded",
    simulator: "recorded",
  });
  assert.equal(model.requests.length, 0);
  assert.equal(deps.calls.length, 0);
});

test("key order does not change the match", async () => {
  const store = inMemorySimulatorStore([LOOKUP], {
    "sim-1": [{ args: { a: 1, b: { c: 2, d: 3 } }, result: "same" }],
  });
  const answer = await simulateToolCall(
    SUBJECT,
    { tool: "lookup_order", args: { b: { d: 3, c: 2 }, a: 1 } },
    fakeSimulateDeps({ store }),
  );
  assert.ok(answer.ok);
  assert.equal(answer.source, "recorded");
});

test("with no exact match the model answers from the schema, notes and the nearest recordings", async () => {
  const many = Array.from({ length: 12 }, (_, i) => recorded(`B${i}`, "shipped"));
  const model = createFakeSimulatorModel((prompt) => ({
    orderId: "A9",
    status: "shipped",
    n: prompt.examples.length,
  }));
  const deps = fakeSimulateDeps({
    store: inMemorySimulatorStore([LOOKUP], { "sim-1": [...many, recorded("A9x", "late")] }),
    model,
  });
  const answer = await simulateToolCall(
    SUBJECT,
    { tool: "lookup_order", args: { orderId: "A9" } },
    deps,
  );
  assert.deepEqual(answer, {
    ok: true,
    result: { orderId: "A9", status: "shipped", n: MAX_EXAMPLES },
    source: "model",
    simulator: "recorded",
  });
  const [prompt] = model.requests;
  assert.equal(prompt?.description, "Finds an order by id.");
  assert.equal(prompt?.notes, "Orders that start with X are cancelled.");
  assert.deepEqual(prompt?.schema, LOOKUP.schema);
  assert.equal(prompt?.examples.length, MAX_EXAMPLES);
});

test("a tool Ratel does not know is answered from the schema and description the call sends", async () => {
  const model = createFakeSimulatorModel(() => ["result"]);
  const answer = await simulateToolCall(
    SUBJECT,
    {
      tool: "new_tool",
      args: { q: "x" },
      schema: { type: "object" },
      description: "A tool the code just added.",
    },
    fakeSimulateDeps({ model }),
  );
  assert.deepEqual(answer, { ok: true, result: ["result"], source: "model", simulator: null });
  assert.equal(model.requests[0]?.description, "A tool the code just added.");
  assert.deepEqual(model.requests[0]?.examples, []);
});

test("over the daily budget the call is refused with simulator_budget and recorded as refused", async () => {
  const model = createFakeSimulatorModel();
  const spend = inMemorySpend();
  // The fake model holds 0.01 USD per call: a budget of 0.015 takes one call.
  const deps = fakeSimulateDeps({ model, spend, budgetUsd: 0.015 });
  const first = await simulateToolCall(SUBJECT, { tool: "t", args: { n: 1 } }, deps);
  assert.ok(first.ok);
  // The first call settled at what it spent (0.001), so a second fits; the third does not.
  const second = await simulateToolCall(SUBJECT, { tool: "t", args: { n: 2 } }, deps);
  assert.ok(second.ok);
  spend.usd.set("org-1:2026-11-30", 0.01);
  const refused = await simulateToolCall(SUBJECT, { tool: "t", args: { n: 3 } }, deps);
  assert.equal(refused.ok, false);
  assert.ok(!refused.ok && refused.code === "simulator_budget");
  assert.equal(model.requests.length, 2);
  const refusal = deps.calls.at(-1);
  assert.equal(refusal?.outcome, "refused_budget");
  assert.equal(refusal?.feature, SIMULATE_FEATURE);
  assert.equal(refusal?.payer, "ratel");
});

test("with no budget (the core) nothing is held", async () => {
  const spend = inMemorySpend();
  const answer = await simulateToolCall(
    SUBJECT,
    { tool: "t", args: {} },
    fakeSimulateDeps({ spend, budgetUsd: null }),
  );
  assert.ok(answer.ok);
  assert.equal(spend.usd.size, 0);
});

test("a refusal of the model's service answers its own code and settles at no cost", async () => {
  const cases = [
    ["budget_exceeded", "ratel_cloud_budget"],
    ["quota_exceeded", "ratel_cloud_quota"],
    ["service_off", "ratel_cloud_off"],
  ] as const;
  for (const [refusal, code] of cases) {
    const spend = inMemorySpend();
    const model = {
      ...createFakeSimulatorModel(),
      async answer(): Promise<never> {
        throw Object.assign(new Error("refused"), { refusal, usd: 0 });
      },
    };
    const deps = fakeSimulateDeps({ model, spend, budgetUsd: 1 });
    const answer = await simulateToolCall(SUBJECT, { tool: "t", args: {} }, deps);
    assert.ok(!answer.ok && answer.code === code, refusal);
    assert.match(answer.message, /Ratel Cloud/, refusal);
    assert.equal(spend.usd.get("org-1:2026-11-30"), 0, refusal);
    assert.equal(deps.calls.at(-1)?.outcome, "error", refusal);
  }
});

test("a failed model call keeps what it held and answers model_failed", async () => {
  const spend = inMemorySpend();
  const model = {
    ...createFakeSimulatorModel(),
    async answer(): Promise<never> {
      throw new Error("secret args in the message");
    },
  };
  const answer = await simulateToolCall(
    SUBJECT,
    { tool: "t", args: {} },
    fakeSimulateDeps({ model, spend, budgetUsd: 1 }),
  );
  assert.deepEqual(answer, {
    ok: false,
    code: "model_failed",
    message: "The simulator model gave no answer.",
  });
  assert.equal(spend.usd.get("org-1:2026-11-30"), 0.01);
});

test("a charged call with no answer settles at its cost and is recorded as an error", async () => {
  const spend = inMemorySpend();
  const model = {
    ...createFakeSimulatorModel(),
    async answer(): Promise<never> {
      throw Object.assign(new Error("stopped"), { usd: 0.003 });
    },
  };
  const deps = fakeSimulateDeps({ model, spend, budgetUsd: 1 });
  const answer = await simulateToolCall(SUBJECT, { tool: "t", args: {} }, deps);
  assert.ok(!answer.ok && answer.code === "model_failed");
  assert.equal(spend.usd.get("org-1:2026-11-30"), 0.003);
  assert.equal(deps.calls.at(-1)?.outcome, "error");
  assert.equal(deps.calls.at(-1)?.costUsd, 0.003);
});

test("a cost the model cannot state (not a number, below zero) settles at what it held", async () => {
  for (const usd of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
    const spend = inMemorySpend();
    const deps = fakeSimulateDeps({
      model: createFakeSimulatorModel(() => ({ ok: true }), usd),
      spend,
      budgetUsd: 1,
    });
    const answer = await simulateToolCall(SUBJECT, { tool: "t", args: {} }, deps);
    assert.ok(answer.ok);
    assert.equal(spend.usd.get("org-1:2026-11-30"), 0.01, String(usd));
    assert.equal(deps.calls.at(-1)?.costUsd, 0.01, String(usd));
  }
});

test("without a simulator model a call with no exact match is refused with no_simulator_model", async () => {
  const deps = fakeSimulateDeps({ model: null, budgetUsd: 1 });
  const answer = await simulateToolCall(SUBJECT, { tool: "t", args: {} }, deps);
  assert.deepEqual(answer, {
    ok: false,
    code: "no_simulator_model",
    message: "Simulated tool answers from a model are part of Ratel Cloud.",
  });
  assert.equal(deps.calls.length, 0);
});

test("without a simulator model an exact recorded call still answers", async () => {
  const answer = await simulateToolCall(
    SUBJECT,
    { tool: "lookup_order", args: { orderId: "A1" } },
    fakeSimulateDeps({
      model: null,
      store: inMemorySimulatorStore([LOOKUP], { "sim-1": [recorded("A1", "shipped")] }),
    }),
  );
  assert.deepEqual(answer, {
    ok: true,
    result: { orderId: "A1", status: "shipped" },
    source: "recorded",
    simulator: "recorded",
  });
});

test("the core records the model call of an answer with its cost, as Ratel pays", async () => {
  const deps = fakeSimulateDeps({ model: createFakeSimulatorModel(() => 1, 0.004) });
  await simulateToolCall(SUBJECT, { tool: "t", args: {} }, deps);
  assert.equal(deps.calls.length, 1);
  const [call] = deps.calls;
  assert.equal(call?.outcome, "ok");
  assert.equal(call?.feature, SIMULATE_FEATURE);
  assert.equal(call?.payer, "ratel");
  assert.equal(call?.model, "fake-simulator");
  assert.equal(call?.costUsd, 0.004);
  assert.equal(call?.projectId, "p1");
});

test("the model never reads secrets of the call's args: it gets the redacted args", async () => {
  const model = createFakeSimulatorModel();
  await simulateToolCall(
    SUBJECT,
    {
      tool: "t",
      args: { api_key: "hunter2hunter2", q: "use sk-ant-api03-abcdefghijklmnopqrstuvwx" },
    },
    fakeSimulateDeps({ model }),
  );
  const text = JSON.stringify(model.requests[0]);
  assert.ok(!text.includes("hunter2hunter2"), text);
  assert.ok(!text.includes("sk-ant-api03-abcdefghijklmnopqrstuvwx"), text);
});
