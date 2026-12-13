import assert from "node:assert/strict";
import { test } from "node:test";
import type { HealthPageModel } from "@/lib/readings/trace-signals/view";
import type { WorkflowsView } from "@/lib/readings/trace-signals/view-workflows";
import { issueGroupCount } from "@/lib/views/health/issue-count";
import { issueRows, issuesLine } from "@/lib/views/health/issue-rows";
import { MOCK_HEALTH_MODEL } from "@/lib/views/health/mock-fixture";
import { signal } from "@/lib/views/health/workflows-view-fixtures";
import { ATTENTION_LIMIT } from "@/lib/views/home/attention";
import { overviewAttention } from "@/lib/views/home/load";

/**
 * FCI-41: the Overview's "Problems found" and Agent health's "N issues" are one number,
 * `issueGroupCount`, for the same reading.
 */

/** Agent health's own count: its Issues rows that are not too early to call. */
function healthCount(model: HealthPageModel): number {
  const rows = issueRows({
    projectId: "p1",
    signals: model.signals,
    tooEarly: model.tooEarly,
    tasks: [],
    fixes: null,
    score: null,
  });
  return rows.filter((row) => row.tone !== "early").length;
}

function overviewCount(model: HealthPageModel, steps: readonly (readonly string[])[] = []) {
  return overviewAttention({
    projectId: "p1",
    window: 7,
    traces: { count: 100, errorCount: 0 },
    health: model,
    healthWindow: 7,
    fixes: null,
    pendingRewrites: null,
    tasks: { byId: {}, steps },
    unanswered: [],
    contextSuggestions: [],
    contextSplit: null,
  });
}

test("the Overview and Agent health count the same issues for the same reading", () => {
  const count = issueGroupCount(MOCK_HEALTH_MODEL);
  assert.ok(count > 0);
  assert.equal(healthCount(MOCK_HEALTH_MODEL), count);
  assert.equal(overviewCount(MOCK_HEALTH_MODEL).issueCount, count);
  const line = issuesLine(
    issueRows({ ...rowsInput(MOCK_HEALTH_MODEL) }),
    MOCK_HEALTH_MODEL.signals,
  );
  assert.match(line, new RegExp(`^${count} issues?`));
});

test("a chain of a task's own steps still counts on both pages, though the Overview lists it apart", () => {
  const model: HealthPageModel = {
    ...MOCK_HEALTH_MODEL,
    signals: [
      signal("s1", "tool_mostly_failing", "tool", "lookup", ["lookup"]),
      {
        ...signal("s2", "sequence_chain", "tool_pair", "a→b", ["a", "b"]),
        fixRoute: "workflow_skill",
      },
    ],
  };
  const overview = overviewCount(model, [["a", "b"]]);
  assert.equal(issueGroupCount(model), 2);
  assert.equal(overview.issueCount, 2);
  assert.ok(overview.items.length <= ATTENTION_LIMIT);
});

test("chains folded under one task are one row each on Agent health, and count so", () => {
  const chains = ["c1", "c2", "c3"].map((id) => ({
    ...signal(id, "sequence_chain", "tool_pair", id, [`${id}-a`, `${id}-b`]),
    fixRoute: "workflow_skill" as const,
  }));
  const workflows = {
    items: [{ id: "w1", name: "Refund" }],
    chainOwners: { c1: "w1", c2: "w1" },
    blocked: null,
  } as unknown as WorkflowsView;
  const model: HealthPageModel = { ...MOCK_HEALTH_MODEL, signals: chains, workflows };
  // c1 and c2 fold into the Refund row; c3 keeps the chains row: two rows.
  assert.equal(issueGroupCount(model), 2);
  assert.equal(overviewCount(model).issueCount, 2);
});

test("with runs mixed, the run-bound issues leave both counts", () => {
  const model: HealthPageModel = {
    ...MOCK_HEALTH_MODEL,
    signals: [
      signal("s1", "tool_mostly_failing", "tool", "lookup", ["lookup"]),
      signal("s2", "self_correcting", "tool", "search", ["search"]),
    ],
    workflows: { items: [], chainOwners: {}, blocked: "mixed_runs" } as unknown as WorkflowsView,
  };
  assert.equal(issueGroupCount(model), 1);
  assert.equal(overviewCount(model).issueCount, 1);
});

test("the Overview shows at most five rows and points at the rest", () => {
  const signals = (
    [
      "tool_mostly_failing",
      "self_correcting",
      "latency_outlier",
      "magnet",
      "unused_tool",
      "sibling_confusion",
      "dead_tool",
    ] as const
  ).map((kind, index) => signal(`s${index}`, kind, "tool", `t${index}`, [`t${index}`]));
  const model: HealthPageModel = { ...MOCK_HEALTH_MODEL, signals, workflows: null };
  const overview = overviewCount(model);
  assert.equal(overview.items.length, ATTENTION_LIMIT);
  const shown = overview.items.filter((item) => item.mark !== "run").length;
  assert.equal(overview.moreIssues, issueGroupCount(model) - shown);
});

function rowsInput(model: HealthPageModel) {
  return {
    projectId: "p1",
    signals: model.signals,
    tooEarly: model.tooEarly,
    tasks: [],
    fixes: null,
    score: null,
  };
}
