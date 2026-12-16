import assert from "node:assert/strict";
import { test } from "node:test";
import { clickHouseRegistration } from "./register";

test("every ClickHouse drain step gets one retry after a short-lived failure", () => {
  const steps = clickHouseRegistration.drainSteps ?? [];
  assert.ok(steps.length > 0);
  for (const step of steps) assert.equal(step.retryOnTransient, true, step.name);
});

test("the build of the agent run rollup is a drain step", () => {
  const names = (clickHouseRegistration.drainSteps ?? []).map((step) => step.name);
  assert.ok(names.includes("clickhouse_agent_run_rollup"));
});

test("the project names are a drain step", () => {
  const names = (clickHouseRegistration.drainSteps ?? []).map((step) => step.name);
  assert.ok(names.includes("clickhouse_project_names"));
});
