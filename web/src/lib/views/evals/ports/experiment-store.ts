import type { CaseVersion } from "../domain/case";
import type { Counts, Experiment, Trial, TrialEvidence, TrialOutcome } from "../domain/experiment";
import type { Outage } from "../domain/outage";

export type NewExperiment = Omit<Experiment, "id" | "state" | "createdAt" | "finishedAt">;

/** An experiment never changes, except that it ends. A trial that is done never changes. */
export interface ExperimentStore {
  /** Adds the experiment and its trials, all `pending`. Null: the project has `maxRunning` already. */
  create(input: NewExperiment, maxRunning: number): Promise<Experiment | null>;
  get(projectId: string, experimentId: string): Promise<Experiment | null>;
  /** The newest first. */
  list(projectId: string, limit: number): Promise<Experiment[]>;
  counts(experimentIds: readonly string[]): Promise<Map<string, Counts>>;
  /** In the order of the cases, then of the index. With no output and no tool calls. */
  trials(experimentId: string): Promise<Trial[]>;
  trialEvidence(projectId: string, trialId: string): Promise<TrialEvidence | null>;
  /** Whether the row of the trial was copied from a trace turn: its output is captured text. */
  trialFromTrace(projectId: string, trialId: string): Promise<boolean>;
  /**
   * The output of each trial that has one, as text cut to `chars` (a string as it is, other JSON as
   * its text), by the trial id. The grid reads it with no large value.
   */
  outputPreviews(experimentId: string, chars: number): Promise<Map<string, string>>;
  caseVersions(versionIds: readonly string[]): Promise<CaseVersion[]>;
  /** Some of the running experiments. Each call mixes them, so none waits for an older one. */
  listRunning(limit: number): Promise<Experiment[]>;
  /** The same, with the ids only: the lane reads them every few seconds. */
  listRunningIds(limit: number): Promise<Array<Pick<Experiment, "id" | "projectId">>>;
  caseVersion(versionId: string): Promise<CaseVersion | null>;

  /**
   * `pending` to `starting`, while at most `open` trials of the project are open. At most `limit`
   * trials in this claim.
   */
  claimStarts(
    experiment: Pick<Experiment, "id" | "projectId">,
    open: number,
    now: Date,
    limit?: number,
  ): Promise<Trial[]>;
  /** `starting` to `running`. */
  markRunning(trialId: string, sandboxRunId: string): Promise<void>;
  /**
   * `starting` back to `pending`: the next step tries again. With `waitingSince`, a VM start budget
   * holds the trial: its `startWaitingSince` becomes that time, when it has none.
   */
  releaseStart(trialId: string, waitingSince?: Date): Promise<void>;
  /** A VM start budget holds the next `limit` pending trials: they wait since `since`, or longer. */
  holdStarts(experimentId: string, limit: number, since: Date): Promise<void>;
  listRunningTrials(experimentId: string, limit: number): Promise<Trial[]>;
  /** `running` to `scoring`. The number of this try, from 1, or null when another process has it. */
  claimScoring(trialId: string, now: Date): Promise<number | null>;
  /** `scoring` back to `pending`: the run of the trial did not start, so nothing was scored. */
  startAgain(trialId: string): Promise<void>;
  /** Ends each `pending` trial of the experiment. Returns their number. */
  endPending(experimentId: string, outcome: TrialOutcome): Promise<number>;
  outageOf(experimentId: string): Promise<Outage | null>;
  /** The provider failed at this time. The outage goes on, or a new one starts. */
  providerFailed(experimentId: string, at: Date): Promise<Outage>;
  /** Takes the next try of the provider in this outage. False when another process took it. */
  takeProviderTry(experimentId: string, outage: Outage, now: Date): Promise<boolean>;
  /** A trial got its machine at this time: an outage whose last try was not later is over. */
  providerWorked(experimentId: string, at: Date): Promise<void>;
  /** Ends a trial that is not done. */
  finish(trialId: string, outcome: TrialOutcome): Promise<void>;
  /** The scorings that a process left: `scoring` to `running`. */
  releaseStoppedScorings(experimentId: string, before: Date): Promise<void>;
  /** Ends the starts that a process left. Returns their number. */
  endStoppedStarts(experimentId: string, before: Date, outcome: TrialOutcome): Promise<number>;
  /** Closes an experiment with no open trial. True one time. */
  close(experimentId: string, now: Date): Promise<boolean>;
}
