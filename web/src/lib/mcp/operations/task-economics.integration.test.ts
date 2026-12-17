import assert from "node:assert/strict";
import { test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { type DispatchSuccess, dispatchOperation } from "@/lib/mcp/dispatch";
import { buildRegistry } from "@/lib/mcp/registry";
import type { Organization } from "@/lib/platform/organizations";
import { loadTaskEconomics } from "@/lib/views/health/task-economics/load";
import {
  NOW,
  PROJECT_ID,
  seededTaskEconomics,
} from "@/lib/views/health/task-economics/test-support";
import { taskEconomicsOperations } from "./task-economics";

/**
 * get_task_economics over a migrated database gives the loader's numbers:
 * the same totals, days and intents the console reads.
 */

const auth: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT_ID,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "free" },
};

test("get_task_economics returns the same numbers as the loader", async () => {
  const { db } = await seededTaskEconomics();
  const load = (projectId: string, windowDays: number, now: Date) =>
    loadTaskEconomics(projectId, windowDays, { db, now, minTasks: 5 });
  const operations = taskEconomicsOperations({
    getOrganization: async () =>
      ({
        id: "org-1",
        limitOverrides: {
          matchQualityRunsPerMonth: 0,
          agentHealthSignalsShown: 3,
          agentHealthEvidenceTurns: 0,
          agentHealthWindowDays: 30,
        },
      }) as unknown as Organization,
    sentimentAnalysisEnabled: async () => true,
    loadTaskEconomics: load,
    contentOptIn: async () => true,
    now: () => NOW,
  });
  const result = await dispatchOperation(
    "get_task_economics",
    { projectId: PROJECT_ID, windowDays: 7 },
    { registry: buildRegistry(operations), auth },
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  const out = (result as DispatchSuccess).data as {
    totals: Record<string, number | null>;
    days: Array<{ day: string; traffic: number; successful: number }>;
    intents: Array<{ label: string | null; traffic: number; successful: number }>;
    coverage: number | null;
  };
  const report = await load(PROJECT_ID, 7, NOW);

  assert.ok(report.totals.traffic > 0);
  assert.deepEqual(out.totals, {
    traffic: report.totals.traffic,
    successful: report.totals.successful,
    completed: report.totals.completed,
    completedAfterFriction: report.totals.friction,
    notCompleted: report.totals.failed,
    successRate: report.totals.successRate,
    costPerSuccessUsd: report.totals.costPerSuccess,
    spendUsd: report.totals.spendUsd,
    pricedTasks: report.totals.pricedTasks,
    pricedSuccessful: report.totals.pricedSuccessful,
    coverage: report.totals.coverage,
    unknown: report.totals.unknown,
  });
  assert.deepEqual(
    out.days.map((day) => [day.day, day.traffic, day.successful]),
    report.days.map((day) => [day.day, day.traffic, day.successful]),
  );
  assert.deepEqual(
    out.intents.map((intent) => [intent.label, intent.traffic, intent.successful]),
    report.intents.map((intent) => [intent.label, intent.traffic, intent.successful]),
  );
  assert.equal(out.coverage, report.totals.coverage);
});
