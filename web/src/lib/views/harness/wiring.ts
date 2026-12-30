import { loadJobPriceBook } from "@/lib/ingest/model-pricing/price-book";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { harnessTraining } from "@/lib/platform/harness-training";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { providersForProject } from "@/lib/platform/provider-routing";
import { usageLimits } from "@/lib/platform/usage-limits";
import { models } from "@/lib/readings/models";
import { addNotice } from "@/lib/views/alerts/notices";
import {
  DAILY_ORG_BUDGET_USD,
  REPLAY_MAX_STEPS,
  resolveEvalModels,
} from "@/lib/views/eval-gate/models";
import { readRecording } from "@/lib/views/eval-gate/replay";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { projectTaskNames } from "@/lib/views/evals/adapters/task-names";
import { experimentDeps } from "@/lib/views/evals/experiment-deps";
import { judgeDeps } from "@/lib/views/evals/judge-deps";
import { configReadsOf, sandboxRunsToday } from "@/lib/views/sandboxes";
import { resolveJudgeEngine } from "@/lib/views/scorers/judge";
import { contentOptIn } from "@/lib/views/session-replay/runs";
import { recentTurns } from "./cases";
import { ownAgentNow } from "./evaluator";
import { loadRecordings } from "./evaluators/recordings";
import { harnessEnabledForProject } from "./gate";
import type { LiveScoringDeps } from "./live-scoring";
import { HARNESS_METHODS } from "./methods";
import { completeWithinBudget } from "./model";
import type { RoundFunds } from "./month-budget";
import { createHarnessDeps } from "./pipeline";
import type { HarnessDb } from "./queries";
import { queueHarnessRun } from "./queue";
import { answerCost, liveCostDeps } from "./round-cost";
import { approvedRules } from "./rules";
import type { HarnessDeps } from "./run";
import { promptBase } from "./run-part";
import type { SelfHealingDeps } from "./self-healing";
import type { SettingsDeps } from "./settings";
import type { ShipDeps } from "./ship";
import type { SightDeps } from "./sight";
import type { StartHarnessDeps } from "./start";
import { MIN_RULES } from "./thresholds";
import { liveTrackDeps } from "./track";
import type { WatchDeps } from "./watch";

/** The newest turns that show if the traces share a prompt. */
const SHARED_PROMPT_TURNS = 20;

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
    rules: async (id) => (await approvedRules(id, db)).map(({ asEval }) => asEval),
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

function liveFunds(db: HarnessDb): RoundFunds {
  return {
    training: harnessTraining(),
    now: () => new Date(),
    async prices(subject) {
      const [answer, judge, rules] = await Promise.all([
        answerCost(subject.projectId, liveCostDeps(db)),
        judgeDeps().judge.judgeFor(subject),
        approvedRules(subject.projectId, db),
      ]);
      return {
        answerUsd: answer.usd,
        judgeUsdPerToken: judge?.payer === "ratel" ? judge.usdPerInputToken : 0,
        rules: Math.max(MIN_RULES, rules.length),
      };
    },
  };
}

export function liveStartDeps(): StartHarnessDeps {
  const db = getDb();
  return {
    db,
    enabled: (projectId) => harnessEnabledForProject(projectId),
    funds: liveFunds(db),
    queue: (projectId, runId) => queueHarnessRun(projectId, runId, db),
  };
}

export function liveScoringDeps(): LiveScoringDeps {
  return {
    db: getDb(),
    client: telemetryReadClient,
    now: () => new Date(),
    engine: async (projectId) =>
      resolveJudgeEngine((await providersForProject(projectId)).decisions),
  };
}

export function liveHealingDeps(): SelfHealingDeps {
  return {
    ...liveSettingsDeps(),
    topicNames: projectTaskNames,
  };
}

/** Whether a new run like this one would use the project's own agent in a sandbox. */
export function liveOwnAgent(db: HarnessDb = getDb()): WatchDeps["ownAgent"] {
  return (run) =>
    ownAgentNow(run, {
      experiments: experimentDeps(),
      configReads: (runs) => configReadsOf(runs, db),
    });
}

export function liveWatchDeps(): WatchDeps {
  const db = getDb();
  return {
    db,
    client: telemetryReadClient,
    now: () => new Date(),
    topicNames: projectTaskNames,
    start: liveStartDeps(),
    organizationIdOf: async (projectId) =>
      (await getOrganizationByProjectId(projectId))?.id ?? null,
    tracesSharePrompt: liveSettingsDeps().tracesSharePrompt,
    ownAgent: liveOwnAgent(db),
    tell: (notice) => addNotice(notice, db),
  };
}

async function recordedSystems(projectId: string, turnIds: readonly string[], db: HarnessDb) {
  const recordings = await loadRecordings(projectId, turnIds, db);
  return new Map(
    [...recordings].map(([turnId, { run, calls }]) => [
      turnId,
      {
        startedAt: new Date(run.startedAt),
        system: readRecording(run, calls)?.system ?? null,
      },
    ]),
  );
}

export function liveSightDeps(): SightDeps {
  const db = getDb();
  return {
    ...liveTrackDeps(db),
    readContent: contentOptIn,
    systems: (projectId, turnIds) => recordedSystems(projectId, turnIds, db),
    tell: (notice) => addNotice(notice, db),
  };
}

export function liveSettingsDeps(): SettingsDeps {
  const db = getDb();
  return {
    db,
    client: telemetryReadClient,
    enabled: (projectId) => harnessEnabledForProject(projectId),
    now: () => new Date(),
    async tracesSharePrompt(projectId) {
      if (!(await contentOptIn(projectId))) return false;
      const turns = await recentTurns(projectId, db, SHARED_PROMPT_TURNS);
      const recorded = await recordedSystems(
        projectId,
        turns.map(({ id }) => id),
        db,
      );
      const systems = [...recorded.values()].map(({ system }) => system);
      return promptBase("prompt", null, systems).ok;
    },
  };
}

export function liveShipDeps(): ShipDeps {
  return {
    db: getDb(),
    enabled: (projectId) => harnessEnabledForProject(projectId),
    now: () => new Date(),
  };
}
