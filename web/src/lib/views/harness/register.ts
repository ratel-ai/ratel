import type { HarnessTrainingPort } from "@/lib/contracts/harness-training";
import type { JobRecord, Registration } from "@/lib/contracts/registry";
import { JOB_ASKS, jobAskFor } from "@/lib/jobs/job-ask";
import { inProjectLogContext } from "@/lib/jobs/project-context";
import { getDb } from "@/lib/platform/db/client";
import { harnessTraining } from "@/lib/platform/harness-training";
import { getLogger } from "@/lib/platform/logger";
import { evalGateSeams } from "@/lib/views/eval-gate/seams";
import { harnessEnabledForProject, harnessOffForAll } from "./gate";
import { type LiveScoringResult, projectsWithPartOn, scoreLiveTasks } from "./live-scoring";
import { harnessSpendSince, listOpenHarnessRuns, markReported, unreportedRuns } from "./queries";
import { ADVANCE_HARNESS_RUN_JOB, type AdvancePayload, queueHarnessRun } from "./queue";
import { advanceHarnessRun } from "./run";
import { lookAtLiveTexts, projectsToLookAt, type SightResult } from "./sight";
import { tellRoundEnd, watchProject } from "./watch";
import { liveHarnessDeps, liveScoringDeps, liveSightDeps, liveWatchDeps } from "./wiring";

/**
 * What the Harness optimizer contributes to the background machinery (ADR-0039): the job
 * `advance_harness_run`, a drain step that queues it again for each open run, because a run
 * waits for its eval runs between two jobs, one that gives the cost of the ended runs to the edition,
 * one that scores live tasks for the parts that are on, one that looks at the quality once a day, and one that
 * looks for copied texts in new traces and compares what went live. Each reads the `harness` switch: off,
 * nothing runs, and an open run stays where it is.
 */

/** The open runs that one tick queues. */
const LIMIT = 500;
/** No project starts its live scoring after this. The order is random, so each one gets a turn. */
const LIVE_MS = 20_000;

const logger = getLogger("harness/register");

export type HarnessRegistrationDeps = {
  offForAll: () => boolean;
  enabled: (projectId: string) => Promise<boolean>;
  listOpen: () => Promise<Array<{ id: string; projectId: string }>>;
  queue: (projectId: string, runId: string) => Promise<{ queued: boolean }>;
  advance: (projectId: string, runId: string) => Promise<unknown>;
  /** The projects where a person turned a part on. */
  listOn: () => Promise<string[]>;
  scoreLive: (projectId: string) => Promise<LiveScoringResult>;
  /** Looks at the quality of a project, at most once a day. */
  watch: (projectId: string) => Promise<{ outcome: string } | null>;
  /** The projects with a text that can be live. */
  listToLookAt: () => Promise<string[]>;
  lookAt: (projectId: string) => Promise<SightResult>;
  /** The ended runs whose cost the edition does not have yet. */
  listUnreported: () => ReturnType<typeof unreportedRuns>;
  report: HarnessTrainingPort["recordRound"];
  markReported: (runId: string) => Promise<void>;
};

export function createHarnessRegistration(deps: HarnessRegistrationDeps): Registration {
  const advance = async (job: JobRecord) => {
    if (!(await deps.enabled(job.projectId))) return { status: "off" };
    const { runId } = (job.payload ?? {}) as Partial<AdvancePayload>;
    if (!runId) return { status: "no_run" };
    return deps.advance(job.projectId, runId);
  };
  return {
    jobs: {
      [ADVANCE_HARNESS_RUN_JOB]: inProjectLogContext(
        jobAskFor<AdvancePayload>(JOB_ASKS.advance_harness_run),
        advance,
      ),
    },
    drainSteps: [
      {
        name: "harness_runs",
        phase: "before",
        run: async () => {
          if (deps.offForAll()) return { queuedHarnessRuns: 0 };
          let queuedHarnessRuns = 0;
          for (const { id, projectId } of await deps.listOpen()) {
            try {
              if (!(await deps.enabled(projectId))) continue;
              if ((await deps.queue(projectId, id)).queued) queuedHarnessRuns += 1;
            } catch (err) {
              logger.error({ err, project_id: projectId, run_id: id }, "harness_run_not_queued");
            }
          }
          return { queuedHarnessRuns };
        },
      },
      {
        name: "harness_round_costs",
        phase: "before",
        run: async () => {
          if (deps.offForAll()) return { reportedHarnessRuns: 0 };
          let reportedHarnessRuns = 0;
          for (const {
            id,
            projectId,
            organizationId,
            kind,
            costUsd,
          } of await deps.listUnreported()) {
            try {
              await deps.report({ projectId, organizationId }, { reference: id, kind, costUsd });
              await deps.markReported(id);
              reportedHarnessRuns += 1;
            } catch (err) {
              logger.error({ err, project_id: projectId, run_id: id }, "harness_cost_not_reported");
            }
          }
          return { reportedHarnessRuns };
        },
      },
      {
        // After the scorers' own sweep, so a task that it takes is not scored here first.
        name: "harness_live_scores",
        phase: "after",
        run: async () => {
          const total = { harnessLiveTasks: 0, harnessLiveScores: 0 };
          if (deps.offForAll()) return total;
          const deadline = Date.now() + LIVE_MS;
          for (const projectId of await deps.listOn()) {
            if (Date.now() >= deadline) break;
            try {
              if (!(await deps.enabled(projectId))) continue;
              const { chosen, scores } = await deps.scoreLive(projectId);
              total.harnessLiveTasks += chosen;
              total.harnessLiveScores += scores;
            } catch (err) {
              logger.error({ err, project_id: projectId }, "harness_live_scoring_failed");
            }
          }
          return total;
        },
      },
      {
        // Before the watch, which starts no round while a new text is compared.
        name: "harness_live_texts",
        phase: "after",
        run: async () => {
          const total = { harnessTextsSeen: 0, harnessTextsCompared: 0 };
          if (deps.offForAll()) return total;
          const deadline = Date.now() + LIVE_MS;
          for (const projectId of await deps.listToLookAt()) {
            if (Date.now() >= deadline) break;
            try {
              if (!(await deps.enabled(projectId))) continue;
              const { seen, compared } = await deps.lookAt(projectId);
              total.harnessTextsSeen += seen;
              total.harnessTextsCompared += compared;
            } catch (err) {
              logger.error({ err, project_id: projectId }, "harness_live_texts_failed");
            }
          }
          return total;
        },
      },
      {
        name: "harness_watch",
        phase: "after",
        run: async () => {
          const total = { harnessDecisions: 0, harnessRoundsStarted: 0 };
          if (deps.offForAll()) return total;
          const deadline = Date.now() + LIVE_MS;
          for (const projectId of await deps.listOn()) {
            if (Date.now() >= deadline) break;
            try {
              if (!(await deps.enabled(projectId))) continue;
              const decision = await deps.watch(projectId);
              if (decision) total.harnessDecisions += 1;
              if (decision?.outcome === "started") total.harnessRoundsStarted += 1;
            } catch (err) {
              logger.error({ err, project_id: projectId }, "harness_watch_failed");
            }
          }
          return total;
        },
      },
    ],
  };
}

if (!evalGateSeams.spendSince.includes(harnessSpendSince)) {
  evalGateSeams.spendSince.push(harnessSpendSince);
}

export const harnessRegistration: Registration = createHarnessRegistration({
  offForAll: () => harnessOffForAll(),
  enabled: (projectId) => harnessEnabledForProject(projectId),
  listOpen: () => listOpenHarnessRuns(LIMIT),
  queue: (projectId, runId) => queueHarnessRun(projectId, runId),
  advance: async (projectId, runId) => {
    const result = await advanceHarnessRun(projectId, runId, await liveHarnessDeps(projectId));
    await tellRoundEnd(projectId, runId, liveWatchDeps());
    return result;
  },
  watch: (projectId) => watchProject(projectId, liveWatchDeps()),
  listToLookAt: () => projectsToLookAt(new Date(), LIMIT, getDb()),
  lookAt: (projectId) => lookAtLiveTexts(projectId, liveSightDeps()),
  listOn: () => projectsWithPartOn(getDb()),
  scoreLive: (projectId) => scoreLiveTasks(projectId, liveScoringDeps()),
  listUnreported: () => unreportedRuns(LIMIT),
  report: (subject, cost) => harnessTraining().recordRound(subject, cost),
  markReported: (runId) => markReported(runId, new Date()),
});
