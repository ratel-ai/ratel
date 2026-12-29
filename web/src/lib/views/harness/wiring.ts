import { loadJobPriceBook } from "@/lib/ingest/model-pricing/price-book";
import { getDb } from "@/lib/platform/db/client";
import { providersForProject } from "@/lib/platform/provider-routing";
import { usageLimits } from "@/lib/platform/usage-limits";
import { models } from "@/lib/readings/models";
import {
  DAILY_ORG_BUDGET_USD,
  REPLAY_MAX_STEPS,
  resolveEvalModels,
} from "@/lib/views/eval-gate/models";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { experimentDeps } from "@/lib/views/evals/experiment-deps";
import { configReadsOf, sandboxRunsToday } from "@/lib/views/sandboxes";
import { loadRecordings } from "./evaluators/recordings";
import { harnessEnabledForProject } from "./gate";
import { HARNESS_METHODS } from "./methods";
import { completeWithinBudget } from "./model";
import { createHarnessDeps } from "./pipeline";
import { queueHarnessRun } from "./queue";
import type { HarnessDeps } from "./run";
import type { ShipDeps } from "./ship";
import type { StartHarnessDeps } from "./start";

/** The Harness optimizer on the database, the model kit and the evals (ADR-0039). */

export async function liveHarnessDeps(projectId: string): Promise<HarnessDeps> {
  const db = getDb();
  const { claude } = await providersForProject(projectId);
  const now = () => new Date();
  return createHarnessDeps({
    db,
    now,
    methods: HARNESS_METHODS,
    datasets: createDrizzleDatasetStore(db),
    experiments: experimentDeps(),
    configReads: (runs) => configReadsOf(runs, db),
    standIn: {
      models: async () => resolveEvalModels(undefined, undefined, undefined, undefined, claude),
      recordings: (id, turnIds) => loadRecordings(id, turnIds, db),
      prices: (id) => loadJobPriceBook(id, db),
      dailyBudgetUsd: DAILY_ORG_BUDGET_USD,
      maxSteps: REPLAY_MAX_STEPS,
    },
    limits: usageLimits(),
    runsToday: (id) => sandboxRunsToday(id, db),
    complete: (run, feature, request) =>
      completeWithinBudget(run, feature, request, {
        db,
        now,
        model: (id) => models.text(id, { claude }),
        dailyBudgetUsd: DAILY_ORG_BUDGET_USD,
      }),
  });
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

export function liveShipDeps(): ShipDeps {
  return {
    db: getDb(),
    enabled: (projectId) => harnessEnabledForProject(projectId),
    now: () => new Date(),
  };
}
