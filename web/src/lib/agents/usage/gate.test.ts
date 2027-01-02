import assert from "node:assert/strict";
import { test } from "node:test";
import { ossEntitlements } from "@/lib/adapters/oss/entitlements";
import { checkAgentBudget } from "@/lib/platform/entitlements";
import { agentBudgetGate } from "./gate";

const ORG = "22222222-2222-4222-8222-222222222222";

test("the open-source edition always allows: core never refuses an agent call", async () => {
  assert.ok(ossEntitlements.checkAgentBudget);
  for (const userId of [null, "user_1"]) {
    for (let call = 0; call < 1_000; call += 1) {
      const answer: { allowed: boolean } = await ossEntitlements.checkAgentBudget({
        organizationId: ORG,
        userId,
      });
      assert.equal(answer.allowed, true);
    }
  }
  assert.deepEqual(await checkAgentBudget({ organizationId: ORG, userId: null }), {
    allowed: true,
  });
  assert.deepEqual(
    await agentBudgetGate()({ organizationId: ORG, userId: "user_1", reserveUsd: 0.05 }),
    {
      allowed: true,
    },
  );
});

const REFUSED = {
  allowed: false,
  cap: "organization",
  resetsAt: "2027-01-02T15:48:58.000Z",
  message: "This organization used its weekly budget. Change it in https://example.com/budget.",
} as const;

test("a refusal is the edition's words and the day of the reset, and data; core adds no reason", async () => {
  const answer = await agentBudgetGate(async () => REFUSED)({
    organizationId: ORG,
    userId: "user_1",
    reserveUsd: 0.05,
  });
  assert.deepEqual(answer, {
    allowed: false,
    message: `The agent stopped: ${REFUSED.message} It resets on Sat 2 Jan.`,
    limit: { cap: "organization", resetsAt: REFUSED.resetsAt },
  });
});

test("the gate passes the organization, the person and the call's worst case to the edition", async () => {
  const asked: unknown[] = [];
  await agentBudgetGate(async (request) => {
    asked.push(request);
    return { allowed: true };
  })({ organizationId: ORG, userId: null, reserveUsd: 0.05 });
  assert.deepEqual(asked, [{ organizationId: ORG, userId: null, reserveUsd: 0.05 }]);
});

test("a budget that could not be read refuses, and names no used cap", async () => {
  const gate = agentBudgetGate(async () => ({
    allowed: false,
    cap: "organization",
    resetsAt: null,
    message: "The agent budget could not be checked.",
    unchecked: true,
  }));
  const answer = await gate({ organizationId: ORG, userId: "user_1", reserveUsd: 0.05 });
  assert.equal(answer.allowed, false);
  assert.equal("limit" in answer, false);
});
