import { getConfig } from "@/config";
import type { Registration } from "@/lib/contracts/registry";
import { getLogger } from "@/lib/platform/logger";
import type { Experiment } from "./domain/experiment";
import { advance, experimentDeps } from "./experiment-deps";
import type { ExperimentDeps } from "./experiments";
import { evalsEnabledForProject, evalsOffForAll } from "./gate";
import { evalRunsLane } from "./run-lane";

/** The experiments that one tick moves. */
const LIMIT = 50;
/** A tick takes no more trials after this: the jobs of every project wait for it. */
const STEP_MS = 20_000;

const logger = getLogger("evals/register");

export type EvalsRegistrationDeps = {
  /** Read on each step: the wiring imports modules that import the registry. */
  experiments: () => ExperimentDeps;
  enabled: (projectId: string) => Promise<boolean>;
  offForAll: () => boolean;
  advance: typeof advance;
  now: () => number;
  /** Read once, when a process starts its lanes. */
  runsPerProject: () => number;
};

/**
 * What evals contribute to the background machinery: a step of each open run, which scores the
 * trials whose sandbox run ended, starts the next ones and closes the run. No worker waits for a
 * trial. The lane `eval_runs` takes the step every few seconds. The drain step does it once a
 * minute: the safety net when no process runs the lane.
 */
export function createEvalsRegistration(deps: EvalsRegistrationDeps): Registration {
  return {
    workerLanes: () => [
      evalRunsLane({
        offForAll: deps.offForAll,
        listRunning: (limit) => deps.experiments().experiments.listRunningIds(limit),
        step: async ({ projectId, id }, deadline) => {
          if (!(await deps.enabled(projectId))) return false;
          const experiments = deps.experiments();
          const experiment = await experiments.experiments.get(projectId, id);
          if (experiment?.state === "running") {
            await deps.advance(experiment, experiments, deadline);
          }
          return true;
        },
        onError: logStepFailed,
        now: deps.now,
        runsPerProject: deps.runsPerProject(),
      }),
    ],
    drainSteps: [
      {
        name: "eval_experiments",
        phase: "before",
        run: async () => {
          const totals = {
            startedTrials: 0,
            finishedTrials: 0,
            closedExperiments: 0,
            evalErrors: 0,
          };
          const experiments = deps.experiments();
          const deadline = new Date(deps.now() + STEP_MS);
          for (const experiment of await experiments.experiments.listRunning(LIMIT)) {
            if (deps.now() > deadline.getTime()) break;
            try {
              if (!(await deps.enabled(experiment.projectId))) continue;
              const step = await deps.advance(experiment, experiments, deadline);
              totals.startedTrials += step.started;
              totals.finishedTrials += step.finished;
              if (step.closed) totals.closedExperiments += 1;
            } catch (error) {
              totals.evalErrors += 1;
              logStepFailed(experiment, error);
            }
          }
          return totals;
        },
      },
    ],
  };
}

export const evalsRegistration: Registration = createEvalsRegistration({
  experiments: experimentDeps,
  enabled: (projectId) => evalsEnabledForProject(projectId),
  offForAll: () => evalsOffForAll(),
  advance,
  now: Date.now,
  runsPerProject: () => getConfig().sandboxes.evalRunsPerProject,
});

function logStepFailed(experiment: Pick<Experiment, "id" | "projectId">, error: unknown): void {
  logger.error(
    { project_id: experiment.projectId, experiment_id: experiment.id, err: error },
    "eval experiment step failed",
  );
}
