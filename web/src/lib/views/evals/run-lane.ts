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
 * The loops of one process that take the first run of a project. A loop steps one run at a time. So
 * projects with slow judges hold these loops only when there are as many of them.
 */
export const EVAL_RUN_LOOPS = 4;
/**
 * One more loop, which all projects share: it steps a second run of a project. So a slow judge of
 * one run does not hold the other runs of its project.
 */
const SECOND_RUN_LOOPS = 1;
/** The open runs that one pass of a loop reads. */
const LIMIT = 50;
/** A pass takes no more runs and no more trials after this: a stop of the process waits for it. */
const PASS_MS = 20_000;
/** The other loops of the process leave a run alone for this time after its step. */
const REST_MS = 2_000;
/** The same for a run that cannot move, or whose step failed. */
const REST_AFTER_FAILURE_MS = 60_000;

export function evalRunsLane(deps: EvalRunsLaneDeps): WorkerLane {
  /** The runs that are in a step of this process, by project. */
  const busy = new Map<string, Set<string>>();
  /** The time from which a run takes its next step. */
  const restsUntil = new Map<string, number>();

  const hasLoop = (ofProject: ReadonlySet<string>) => {
    if (ofProject.size !== 1) return ofProject.size === 0;
    const second = [...busy.values()].filter(({ size }) => size > 1).length;
    return second < SECOND_RUN_LOOPS;
  };

  const step = async (run: OpenRun, deadline: Date) => {
    const { id, projectId } = run;
    const ofProject = busy.get(projectId) ?? new Set<string>();
    if (ofProject.has(id) || !hasLoop(ofProject)) return;
    if ((restsUntil.get(id) ?? 0) > deps.now()) return;
    busy.set(projectId, ofProject.add(id));
    let rest = REST_AFTER_FAILURE_MS;
    try {
      if (await deps.step(run, deadline)) rest = REST_MS;
    } catch (error) {
      deps.onError(run, error);
    } finally {
      ofProject.delete(id);
      if (ofProject.size === 0) busy.delete(projectId);
      restsUntil.set(id, deps.now() + rest);
    }
  };

  return {
    name: "eval_runs",
    concurrency: EVAL_RUN_LOOPS + SECOND_RUN_LOOPS,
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
