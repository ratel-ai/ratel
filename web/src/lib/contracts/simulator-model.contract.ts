import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { SimulatorModelPort, SimulatorModelRequest } from "./simulator-model";
import type { UsageSubject } from "./usage-limits";

const SUBJECT: UsageSubject = {
  organizationId: "00000000-0000-4000-8000-0000000000a1",
  projectId: "00000000-0000-4000-8000-0000000000b1",
};

export const SIMULATOR_REQUEST: SimulatorModelRequest = {
  tool: "lookup_order",
  args: { orderId: "A9" },
  schema: { type: "object", properties: { orderId: { type: "string" } } },
  description: "Finds an order by id.",
  notes: "Orders that start with X are cancelled.",
  examples: [{ args: { orderId: "A1" }, result: { orderId: "A1", status: "shipped" } }],
};

/**
 * What every adapter of the simulator model must do. Imported by the test of each adapter, which
 * gives an adapter whose model answers (a fake client is enough).
 */
export function simulatorModelContract(
  label: string,
  make: () => SimulatorModelPort | Promise<SimulatorModelPort>,
): void {
  describe(`simulator model contract: ${label}`, () => {
    test("it names its provider and its model", async () => {
      const model = await make();
      assert.ok(model.provider.length > 0);
      assert.ok(model.model.length > 0);
    });

    test("its most cost is above zero, and a request with more examples costs no less", async () => {
      const model = await make();
      const small = model.maxUsd({ ...SIMULATOR_REQUEST, examples: [] });
      const large = model.maxUsd({
        ...SIMULATOR_REQUEST,
        examples: Array.from({ length: 8 }, () => SIMULATOR_REQUEST.examples[0]!),
      });
      assert.ok(Number.isFinite(small) && small > 0, String(small));
      assert.ok(large >= small);
    });

    test("an answer is JSON and costs no more than the most it can cost", async () => {
      const model = await make();
      const { result, usage } = await model.answer(SIMULATOR_REQUEST, SUBJECT);
      assert.doesNotThrow(() => JSON.stringify(result));
      assert.ok(Number.isFinite(usage.usd) && usage.usd >= 0, String(usage.usd));
      assert.ok(usage.usd <= model.maxUsd(SIMULATOR_REQUEST), String(usage.usd));
    });
  });
}
