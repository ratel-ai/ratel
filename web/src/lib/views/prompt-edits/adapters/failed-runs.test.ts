import assert from "node:assert/strict";
import { test } from "node:test";
import { toFailedRun } from "./failed-runs";

const row = {
  trace_id: "t1",
  at: "2026-12-10 10:00:00.000000",
  agent_key: "support-agent",
  prompt_name: "",
  prompt_version: "",
  prompt_source: "",
  error: "Refund failed",
};

test("a run without prompt attributes names no prompt", () => {
  const run = toFailedRun(row);
  assert.equal(run.prompt, null);
  assert.equal(run.agentKey, "support-agent");
  assert.equal(run.at.toISOString(), "2026-12-10T10:00:00.000Z");
});

test("the prompt attributes name the prompt, its version and its source", () => {
  assert.deepEqual(
    toFailedRun({
      ...row,
      prompt_name: "support-agent",
      prompt_version: "3",
      prompt_source: "platform",
    }).prompt,
    { name: "support-agent", version: 3, source: "platform" },
  );
  assert.deepEqual(
    toFailedRun({ ...row, prompt_name: "support-agent", prompt_version: "x", agent_key: "" })
      .prompt,
    { name: "support-agent", version: null, source: null },
  );
  assert.equal(toFailedRun({ ...row, agent_key: "" }).agentKey, null);
});
