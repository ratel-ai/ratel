import assert from "node:assert/strict";
import { test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { type DispatchResult, type DispatchSuccess, dispatchOperation } from "@/lib/mcp/dispatch";
import { buildRegistry } from "@/lib/mcp/registry";
import type { Organization } from "@/lib/platform/organizations";
import { taskEconomicsReport } from "@/lib/views/health/task-economics/model";
import { taskIssuesReportOf } from "@/lib/views/health/task-issues/test-support";
import {
  TASK_ECONOMICS_OPERATION,
  type TaskEconomicsOperationDeps,
  taskEconomicsOperations,
} from "./task-economics";

/**
 * get_task_economics against an injected loader: the switch, the plan's
 * window, and intent names withheld from a caller that may not read text.
 */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-11T00:00:00Z");

const auth: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "free" },
};

const organization = (agentHealthWindowDays: number) =>
  ({
    id: "org-1",
    limitOverrides: {
      matchQualityRunsPerMonth: 0,
      agentHealthSignalsShown: 3,
      agentHealthEvidenceTurns: 0,
      agentHealthWindowDays,
    },
  }) as unknown as Organization;

const report = (windowDays: number) =>
  taskEconomicsReport({
    windowDays,
    from: new Date(NOW.getTime() - windowDays * 86_400_000),
    to: NOW,
    groups: [
      { day: "2026-12-10", result: "completed", tasks: 3, pricedTasks: 3, costUsd: 3 },
      { day: "2026-12-10", result: "not_completed", tasks: 1, pricedTasks: 1, costUsd: 1 },
    ],
    previousGroups: [],
    intentTasks: [
      { taskId: "t1", result: "completed", priced: true, costUsd: 1 },
      { taskId: "t2", result: "completed", priced: true, costUsd: 1 },
      { taskId: "t3", result: "completed", priced: true, costUsd: 1 },
      { taskId: "t4", result: "not_completed", priced: true, costUsd: 1 },
    ],
    intentOf: new Map([["t1", { id: "i1", label: "Book a room" }]]),
    capped: false,
    minTasks: 5,
    toolCalls: new Map([["completed", 6]]),
  });

function harness(over: Partial<TaskEconomicsOperationDeps> = {}, windowLimit = 30) {
  const asked: number[] = [];
  const deps: TaskEconomicsOperationDeps = {
    getOrganization: async () => organization(windowLimit),
    sentimentAnalysisEnabled: async () => true,
    loadTaskEconomics: async (_projectId, windowDays) => {
      asked.push(windowDays);
      return report(windowDays);
    },
    contentOptIn: async () => true,
    now: () => NOW,
    ...over,
  };
  const run = (params: Record<string, unknown> = {}) =>
    dispatchOperation(
      TASK_ECONOMICS_OPERATION,
      { projectId: PROJECT, ...params },
      { registry: buildRegistry(taskEconomicsOperations(deps)), auth },
    );
  return { run, asked };
}

function data<T>(result: DispatchResult): T {
  assert.equal(result.ok, true, JSON.stringify(result));
  return (result as DispatchSuccess).data as T;
}

interface Out {
  windowDays: number;
  requestedWindowDays?: number;
  totals: { traffic: number; successful: number; costPerSuccessUsd: number | null };
  change: unknown;
  averagesByStatus: unknown;
  days: Array<{ day: string; traffic: number }>;
  intents: Array<{ id: string | null; label: string | null; traffic: number }>;
  coverage: number | null;
  notes: Array<{ kind: string }>;
  contentWithheld?: true;
}

test("get_task_economics returns totals, change, days, intents, coverage and notes", async () => {
  const { run } = harness();
  const out = data<Out>(await run({ windowDays: 7 }));
  assert.equal(out.windowDays, 7);
  assert.equal(out.totals.traffic, 4);
  assert.equal(out.totals.successful, 3);
  assert.ok(Math.abs((out.totals.costPerSuccessUsd ?? 0) - 4 / 3) < 1e-9);
  assert.equal(out.change, null);
  assert.equal(out.days.length, 7);
  assert.deepEqual(out.averagesByStatus, [
    { status: "completed", tasks: 3, toolCalls: 2, costUsd: 1 },
    { status: "completed_after_friction", tasks: 0, toolCalls: null, costUsd: null },
    { status: "not_completed", tasks: 1, toolCalls: 0, costUsd: 1 },
  ]);
  assert.deepEqual(
    out.intents.map((intent) => [intent.id, intent.label, intent.traffic]),
    [
      [null, "No intent", 3],
      ["i1", "Book a room", 1],
    ],
  );
  assert.equal(out.coverage, 1);
  assert.deepEqual(
    out.notes.map((note) => note.kind),
    ["no_comparison"],
  );
  assert.equal(out.contentWithheld, undefined);
});

test("get_task_economics is refused while sentimentAnalysis is off", async () => {
  const { run, asked } = harness({ sentimentAnalysisEnabled: async () => false });
  const result = await run();
  assert.equal(result.ok, false);
  assert.match(JSON.stringify(result), /sentiment_analysis_off/);
  assert.deepEqual(asked, [], "nothing is read");
});

test("get_task_economics cuts the window to the plan's", async () => {
  const { run, asked } = harness({}, 7);
  const out = data<Out>(await run({ windowDays: 30 }));
  assert.equal(out.windowDays, 7);
  assert.equal(out.requestedWindowDays, 30);
  assert.deepEqual(asked, [7]);
});

test("get_task_economics withholds intent names from a caller that may not read text", async () => {
  const { run } = harness({ contentOptIn: async () => false });
  const out = data<Out>(await run());
  assert.equal(out.contentWithheld, true);
  assert.deepEqual(
    out.intents.map((intent) => intent.label),
    ["No intent", null],
  );
  assert.equal(out.totals.traffic, 4, "the numbers stay");
});

test("what to fix first comes with the issues matched, read with the caller's content access", async () => {
  const asked: boolean[] = [];
  const over = (contentOptIn: boolean): Partial<TaskEconomicsOperationDeps> => ({
    contentOptIn: async () => contentOptIn,
    loadTaskIssues: async (request) => {
      asked.push(request.mayRead);
      return taskIssuesReportOf([
        { issue: null, result: "completed", count: 10 },
        { issue: "error_group:a|x", result: "not_completed", count: 9 },
      ]);
    },
  });
  type Fix = { fixFirst?: { text: string; issues: { id: string }[] } | null };
  const out = data<Fix>(await harness(over(true)).run());
  assert.match(out.fixFirst?.text ?? "", /^Fix 1 problem to solve 100% of failed tasks\./);
  assert.deepEqual(
    out.fixFirst?.issues.map((issue) => issue.id),
    ["error_group:a|x"],
  );
  await harness(over(false)).run();
  assert.deepEqual(asked, [true, false]);
  // Session issues off: the answer is as before.
  const off = data<Fix>(await harness({ loadTaskIssues: async () => null }).run());
  assert.equal("fixFirst" in off, false);
});
