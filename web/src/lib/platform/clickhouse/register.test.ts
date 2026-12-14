import assert from "node:assert/strict";
import { test } from "node:test";
import { clickHouseRegistration } from "./register";

test("every ClickHouse drain step gets one retry after a short-lived failure", () => {
  const steps = clickHouseRegistration.drainSteps ?? [];
  assert.ok(steps.length > 0);
  for (const step of steps) assert.equal(step.retryOnTransient, true, step.name);
});
