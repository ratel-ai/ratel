import { type Check, type CheckStore, type EvalRuns, short, type VersionFacts } from "./check";

/**
 * The drain step `pull_request_checks`: moves the checks that wait or run. A check that waits
 * past `wait_until` is `timed_out`; one whose head commit has a ready version now is queued again
 * (a push queues it at once, but its image is built after). A running check is `done` when every
 * run of it ended, and `failed` when a run of it is gone, or when it still has no runs once its
 * `wait_until` (the claim's grace time, `RUN_START_GRACE_MS`) passed.
 */

export type DrainDeps = {
  /** `update` with no change moves a check to the back of `active`. */
  checks: Pick<CheckStore, "active" | "update">;
  runs: Pick<EvalRuns, "state">;
  /** The version of a commit, when it has one. */
  headVersion(check: Check): Promise<VersionFacts | null>;
  queue(check: Check): Promise<unknown>;
  /** Writes the PR comment of a check that changed. A failure never fails the step. */
  post?(checkId: string): Promise<unknown>;
  /** Only flag-on projects move. */
  enabled(projectId: string): Promise<boolean>;
  now(): Date;
};

/** The checks that one tick moves. */
const LIMIT = 100;

export type DrainTotals = { timedOut: number; requeued: number; done: number; failed: number };

export async function advanceChecks(deps: DrainDeps): Promise<DrainTotals> {
  const totals: DrainTotals = { timedOut: 0, requeued: 0, done: 0, failed: 0 };
  const now = deps.now();
  for (const check of await deps.checks.active(LIMIT)) {
    if (!(await deps.enabled(check.projectId).catch(() => false))) {
      await deps.checks.update(check.id, {});
      continue;
    }
    if (check.state === "waiting_image") {
      if (check.waitUntil && check.waitUntil <= now) {
        await deps.checks.update(check.id, {
          state: "timed_out",
          reason: `no image of ${short(check.headSha)} arrived in 30 minutes`,
          waitUntil: null,
        });
        totals.timedOut += 1;
        await deps.post?.(check.id).catch(() => undefined);
        continue;
      }
      const version = await deps.headVersion(check);
      if (version?.status === "ready" || version?.status === "failed") {
        await deps.queue(check);
        totals.requeued += 1;
      }
      await deps.checks.update(check.id, {});
      continue;
    }
    if (check.runs.length === 0) {
      // Claimed, but its runs never started: never `done` with no evals.
      if (check.waitUntil && check.waitUntil > now) {
        await deps.checks.update(check.id, {});
        continue;
      }
      await deps.checks.update(check.id, {
        state: "failed",
        reason: "no run started in time",
        waitUntil: null,
      });
      totals.failed += 1;
      await deps.post?.(check.id).catch(() => undefined);
      continue;
    }
    const ended = await runsEnded(check, deps.runs);
    if (ended === "running") {
      await deps.checks.update(check.id, {});
      continue;
    }
    await deps.checks.update(check.id, {
      state: ended === "gone" ? "failed" : "done",
      reason: ended === "gone" ? "a run of the check was deleted" : null,
    });
    totals[ended === "gone" ? "failed" : "done"] += 1;
    await deps.post?.(check.id).catch(() => undefined);
  }
  return totals;
}

async function runsEnded(
  check: Check,
  runs: Pick<EvalRuns, "state">,
): Promise<"running" | "ended" | "gone"> {
  const ids = check.runs.flatMap((run) => [run.before, run.after]).filter((id) => id !== null);
  let running = false;
  for (const id of ids) {
    const state = await runs.state(check.projectId, id);
    if (state === null) return "gone";
    if (state === "running") running = true;
  }
  return running ? "running" : "ended";
}
