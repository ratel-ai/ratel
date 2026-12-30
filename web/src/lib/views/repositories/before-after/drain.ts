import {
  type Check,
  type CheckStore,
  type EvalRuns,
  noBuildReason,
  noImageReason,
  notPreparedReason,
  short,
  type VersionFacts,
} from "./check";

/**
 * The drain step `pull_request_checks`: moves the checks that wait or run. A check that waits
 * past `wait_until` is `timed_out`, later when its image arrived (`ARRIVED_WAIT_MS`); one whose head commit has a ready version now is queued again
 * (a push queues it at once, but its image is built after). A running check is `done` when every
 * run of it ended, and `failed` when a run of it is gone, or when it still has no runs once its
 * `wait_until` (the claim's grace time, `RUN_START_GRACE_MS`) passed.
 */

export type DrainDeps = {
  /** `update` with no change moves a check to the back of `active`. */
  checks: Pick<CheckStore, "active" | "update" | "timeOut">;
  runs: Pick<EvalRuns, "state">;
  /** The version of the head commit that the check waits for, when it has one. */
  headVersion(check: Check): Promise<Pick<VersionFacts, "status"> | null>;
  queue(check: Check): Promise<unknown>;
  /** Writes the PR comment of a check that changed. A failure never fails the step. */
  post?(checkId: string): Promise<unknown>;
  now(): Date;
};

/** The states of a version whose image arrived. */
const ARRIVED = ["uploaded", "preparing", "ready", "failed"];
/**
 * How long past `wait_until` a check waits for an image that arrived: the 40 minutes that Ratel
 * takes at most to prepare it, and some slack. It is a limit for a build or a job that never ends.
 */
export const ARRIVED_WAIT_MS = 60 * 60_000;

/** The checks that one tick moves. */
const LIMIT = 100;

export type DrainTotals = { timedOut: number; requeued: number; done: number; failed: number };

export async function advanceChecks(deps: DrainDeps): Promise<DrainTotals> {
  const totals: DrainTotals = { timedOut: 0, requeued: 0, done: 0, failed: 0 };
  const now = deps.now();
  for (const check of await deps.checks.active(LIMIT)) {
    if (check.state === "waiting_image") {
      const version = await deps.headVersion(check);
      const arrived = ARRIVED.includes(version?.status ?? "");
      const extra = arrived ? ARRIVED_WAIT_MS : 0;
      if (check.waitUntil && check.waitUntil.getTime() + extra <= now.getTime()) {
        const commit = short(check.headSha);
        const why = check.sourceBuildId
          ? noBuildReason
          : arrived
            ? notPreparedReason
            : noImageReason;
        const reason = why(commit);
        // Since the read, a job can have started the check, or a push can have renewed its wait.
        if (await deps.checks.timeOut(check.id, now, reason)) {
          totals.timedOut += 1;
          await deps.post?.(check.id).catch(() => undefined);
          continue;
        }
      } else if (version?.status === "ready" || version?.status === "failed") {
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
