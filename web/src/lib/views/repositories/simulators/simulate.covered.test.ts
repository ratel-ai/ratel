import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeSimulatorModel } from "@/lib/contracts/simulator-model.fake";
import type { UsageSubject } from "@/lib/contracts/usage-limits";
import { fakeSimulateDeps, inMemorySimulatorStore } from "./fakes";
import type { ToolSimulator } from "./ports";
import { simulateToolCall } from "./simulate";

/** Nightly lane: cases of `simulate.test.ts` that `api.test.ts` and `record.integration.test.ts` cover. */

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
