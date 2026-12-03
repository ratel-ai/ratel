import assert from "node:assert/strict";
import { test } from "node:test";
import { SIMULATOR_REQUEST, simulatorModelContract } from "./simulator-model.contract";
import { createFakeSimulatorModel } from "./simulator-model.fake";

simulatorModelContract("in-memory fake", () => createFakeSimulatorModel());

test("the fake answers with its function and keeps each request it read", async () => {
  const model = createFakeSimulatorModel((request) => ({ echo: request.tool }), 0.002);
  const answer = await model.answer(SIMULATOR_REQUEST, {
    organizationId: "org-1",
    projectId: "p1",
  });
  assert.deepEqual(answer, { result: { echo: "lookup_order" }, usage: { usd: 0.002 } });
  assert.deepEqual(model.requests, [SIMULATOR_REQUEST]);
});
