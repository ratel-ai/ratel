import assert from "node:assert/strict";
import { test } from "node:test";
import { toFailedRun } from "./failed-runs";

const row = {
  trace_id: "t1",
  at: "2026-12-10 10:00:00.000000",
  agent_key: "support-agent",
  prompt_reads: [] as [string, string, string][],
  inferred_matches: [] as [string, string, string][],
  error: "Refund failed",
};

test("a run without prompt attributes names no prompt", () => {
  const run = toFailedRun(row);
  assert.deepEqual(run.prompts, []);
  assert.deepEqual(run.matched, []);
  assert.equal(run.agentKey, "support-agent");
  assert.equal(run.at.toISOString(), "2026-12-10T10:00:00.000Z");
});

test("each read span names one prompt, with its own version and source", () => {
  const run = toFailedRun({
    ...row,
    prompt_reads: [
      ["support-agent", "3", "platform"],
      ["triage", "", "fallback"],
      ["billing", "x", ""],
    ],
  });
  assert.deepEqual(run.prompts, [
    { name: "support-agent", version: 3, source: "platform" },
    { name: "triage", version: null, source: "fallback" },
    { name: "billing", version: null, source: null },
  ]);
  assert.equal(toFailedRun({ ...row, agent_key: "" }).agentKey, null);
});

test("each version ingest matched by a span's prompt text is one match: a version or a candidate", () => {
  assert.deepEqual(
    toFailedRun({
      ...row,
      inferred_matches: [
        ["support-agent", "4", ""],
        ["billing", "", "cand-1"],
      ],
    }).matched,
    [
      { name: "support-agent", version: 4, candidateId: null },
      { name: "billing", version: null, candidateId: "cand-1" },
    ],
  );
});
