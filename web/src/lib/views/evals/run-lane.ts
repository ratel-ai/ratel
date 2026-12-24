import type { WorkerLane } from "@/lib/contracts/registry";
import type { Experiment } from "./domain/experiment";

type OpenRun = Pick<Experiment, "id" | "projectId">;

/**
 * The lane that moves the open eval runs every few seconds, however they started. The sweep's drain
 * step does the same once a minute, for a process that stopped (`register.ts`).
 */
export type EvalRunsLaneDeps = {
  /** Whether no project has evals: the lane then reads nothing. */
  offForAll: () => boolean;
  listRunning: (limit: number) => Promise<OpenRun[]>;
  /** One step of a run, until the deadline. False: the run cannot move now (its project has no evals). */
  step: (run: OpenRun, deadline: Date) => Promise<boolean>;
  onError: (run: OpenRun, error: unknown) => void;
  now: () => number;
};

/**
 * The loops of one process. A loop steps one run at a time and a project has at most one loop, so a
 * slow judge holds the runs of its own project only. The other loops go on with the other projects.
 */
export const EVAL_RUN_LOOPS = 4;
/** The open runs that one pass of a loop reads. */
const LIMIT = 50;
/** A pass takes no more runs and no more trials after this: a stop of the process waits for it. */
const PASS_MS = 20_000;
/** The other loops of the process leave a run alone for this time after its step. */
const REST_MS = 2_000;
/** The same for a run that cannot move, or whose step failed. */
const REST_AFTER_FAILURE_MS = 60_000;

export function evalRunsLane(deps: EvalRunsLaneDeps): WorkerLane {
  /** The projects whose run is in a step of this process. */
  const busy = new Set<string>();
  /** The time from which a run takes its next step. */
  const restsUntil = new Map<string, number>();

  const step = async (run: OpenRun, deadline: Date) => {
    const { id, projectId } = run;
    if (busy.has(projectId) || (restsUntil.get(id) ?? 0) > deps.now()) return;
    busy.add(projectId);
    let rest = REST_AFTER_FAILURE_MS;
    try {
      if (await deps.step(run, deadline)) rest = REST_MS;
    } catch (error) {
      deps.onError(run, error);
    } finally {
      busy.delete(projectId);
      restsUntil.set(id, deps.now() + rest);
    }
  };

  return {
    name: "eval_runs",
    concurrency: EVAL_RUN_LOOPS,
    roles: ["worker", "all"],
    step: async () => {
      if (!deps.offForAll()) {
        for (const [id, until] of restsUntil) if (until <= deps.now()) restsUntil.delete(id);
        const deadline = new Date(deps.now() + PASS_MS);
        for (const run of await deps.listRunning(LIMIT)) {
          if (deps.now() > deadline.getTime()) break;
          await step(run, deadline);
        }
      }
      // Never "ran something": the loop would step again at once, and the trials need seconds.
      return { done: 0, failed: 0 };
    },
  };
}
