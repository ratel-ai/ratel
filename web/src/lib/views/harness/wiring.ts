import { getDb } from "@/lib/platform/db/client";
import { providersForProject } from "@/lib/platform/provider-routing";
import { models } from "@/lib/readings/models";
import { DAILY_ORG_BUDGET_USD } from "@/lib/views/eval-gate/models";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { experimentDeps } from "@/lib/views/evals/experiment-deps";
import { loadHarnessCases, prepareCases } from "./cases";
import { harnessEnabledForProject } from "./gate";
import { HARNESS_METHODS } from "./methods";
import { completeWithinBudget } from "./model";
import { queueHarnessRun } from "./queue";
import type { HarnessDeps } from "./run";
import type { StartHarnessDeps } from "./start";

/** The Harness optimizer on the database, the model kit and the evals (ADR-0039). */

export async function liveHarnessDeps(projectId: string): Promise<HarnessDeps> {
  const db = getDb();
  const { claude } = await providersForProject(projectId);
  const now = () => new Date();
  const datasets = createDrizzleDatasetStore(db);
  return {
    db,
    now,
    methods: HARNESS_METHODS,
    prepare: async (run) => {
      const cases = await prepareCases(run, { db, datasets, traces: experimentDeps().traces });
      if (!cases.ok) return cases;
      return { ok: true, change: { datasetId: cases.datasetId, split: cases.split } };
    },
    loadCases: (run) => loadHarnessCases(run, { datasets }),
    evaluate: async () => ({ status: "refused", message: "Nothing can score a variant yet." }),
    complete: (run, feature, request) =>
      completeWithinBudget(run, feature, request, {
        db,
        now,
        model: (id) => models.text(id, { claude }),
        dailyBudgetUsd: DAILY_ORG_BUDGET_USD,
      }),
    scoreArms: async () => ({ ok: true, done: true }),
  };
}

export function liveStartDeps(): StartHarnessDeps {
  const db = getDb();
  return {
    db,
    enabled: (projectId) => harnessEnabledForProject(projectId),
    methods: HARNESS_METHODS,
    queue: (projectId, runId) => queueHarnessRun(projectId, runId, db),
  };
}
