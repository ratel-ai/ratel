import { desc, eq } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { wilsonInterval } from "@/lib/readings/stats";
import { changedCases } from "./changed-cases";
import { type Improved, type LearnedResult, loadImproved } from "./improved";
import { MAX_MEASURE_ANSWERS, sharesOf } from "./measure";
import { agentAnswersOf, type HarnessDb, listOpenRunsOf } from "./queries";
import {
  type HarnessMeasurementRow,
  type HarnessRunRow,
  harnessMeasurements,
  harnessRuns,
} from "./schema";
import type { Shares } from "./shapley";
import type { CandidateKind, StoredVersion } from "./types";

/**
 * What each part adds to the overall score, in numbers: the same for the Harness page and for
 * `get_harness_shares` (ADR-0039, decision 12). `shares-view.ts` says it in words.
 */

export type VersionScore = {
  /** The new parts in it. None: the agent before Harness. */
  parts: CandidateKind[];
  passed: number;
  scored: number;
  passRate: number | null;
  interval: { low: number; high: number } | null;
  /** The cases whose score an earlier run had. */
  reused: number;
};

export type MeasuredShares = Shares<CandidateKind> & {
  runId: string;
  measuredAt: Date;
  versions: VersionScore[];
};

export type PartGain = {
  part: CandidateKind;
  runId: string;
  before: number;
  after: number;
  better: number;
  worse: number;
};

export type HarnessShares = {
  /** The gain of each improved part in its own run. */
  gains: PartGain[];
  /** The newest measurement that ended with a result. */
  result: MeasuredShares | null;
  /** The part that is not the measured one any more. Null: the result is about the parts of now. */
  stale: CandidateKind | null;
  /** The measurement that goes on, with the agent answers until now. */
  open: { runId: string; answers: number } | null;
  /** Why the newest measurement has no result. */
  problem: string | null;
  /** Both parts have an improved version, and nothing runs. */
  canMeasure: boolean;
  /** What a measurement asks the agent for at most. */
  maxAgentAnswers: number;
};

/** The newest measurements that can hold the last result. */
const NEWEST = 10;

export async function loadShares(
  projectId: string,
  db: HarnessDb = getDb(),
): Promise<HarnessShares> {
  const [improved, measured, openRuns] = await Promise.all([
    loadImproved(projectId, db),
    db
      .select({ run: harnessRuns, row: harnessMeasurements })
      .from(harnessMeasurements)
      .innerJoin(harnessRuns, eq(harnessRuns.id, harnessMeasurements.runId))
      .where(eq(harnessMeasurements.projectId, projectId))
      .orderBy(desc(harnessRuns.createdAt))
      .limit(NEWEST),
    listOpenRunsOf(projectId, db),
  ]);
  const open = openRuns.find(({ kind }) => kind === "measurement");
  const ended = measured.filter(({ run }) => run.finishedAt !== null);
  const found = ended.find(({ run }) => run.status === "completed" && !run.outcomeCode);
  const [last] = ended;
  const { prompt, playbook } = improved;
  return {
    gains: [prompt, playbook].flatMap((one) => (one ? (gainOf(one) ?? []) : [])),
    result: found ? resultOf(found.run, found.row) : null,
    stale: found ? staleOf(found.row, improved) : null,
    open: open ? { runId: open.id, answers: (await agentAnswersOf(open.id, db)).training } : null,
    problem: last && last !== found ? last.run.outcomeMessage : null,
    canMeasure: prompt !== null && playbook !== null && openRuns.length === 0,
    maxAgentAnswers: MAX_MEASURE_ANSWERS,
  };
}

function resultOf(run: HarnessRunRow, row: HarnessMeasurementRow): MeasuredShares | null {
  const shares = sharesOf(run, row.versions);
  return (
    shares && {
      ...shares,
      runId: run.id,
      measuredAt: run.finishedAt ?? run.createdAt,
      versions: versionScores(row.versions),
    }
  );
}

/** Only the cases with a valid result in all versions, so that these rates are the ones in the shares. */
function versionScores(versions: readonly StoredVersion[]): VersionScore[] {
  const valid = versions.map(
    ({ results }) =>
      new Set((results ?? []).flatMap((one) => (one.result === "invalid" ? [] : [one.caseId]))),
  );
  return versions.map(({ parts, results, reused }) => {
    const own = (results ?? []).filter(({ caseId }) => valid.every((ids) => ids.has(caseId)));
    const passed = own.filter(({ result }) => result === "pass").length;
    return {
      parts,
      passed,
      scored: own.length,
      passRate: own.length > 0 ? passed / own.length : null,
      interval: wilsonInterval(passed, own.length),
      reused: reused.length,
    };
  });
}

function staleOf(row: HarnessMeasurementRow, { prompt, playbook }: Improved): CandidateKind | null {
  if (prompt?.candidate.id !== row.promptCandidateId || prompt.original !== row.originalText) {
    return "prompt";
  }
  return playbook?.candidate.id === row.playbookCandidateId ? null : "playbook";
}

function gainOf({ run, candidate, arms }: LearnedResult): PartGain | null {
  const before = arms.find(({ arm }) => arm === "baseline")?.passRate ?? null;
  const after = arms.find(({ arm }) => arm === candidate.kind)?.passRate ?? null;
  if (before === null || after === null) return null;
  const changed = changedCases(arms, candidate.kind);
  return {
    part: candidate.kind,
    runId: run.id,
    before,
    after,
    better: changed?.better.length ?? 0,
    worse: changed?.worse.length ?? 0,
  };
}
