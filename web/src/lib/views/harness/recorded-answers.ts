import { and, eq, like } from "drizzle-orm";
import { callTotals } from "@/lib/views/eval-gate/calls";
import { stepOf } from "@/lib/views/eval-gate/one-step";
import { readRecording } from "@/lib/views/eval-gate/replay";
import type { EvalScorer } from "@/lib/views/evals/domain/eval";
import type { TrialRecord } from "@/lib/views/evals/domain/score";
import type { JudgeDeps } from "@/lib/views/evals/judge";
import { scoreRecord } from "@/lib/views/evals/score-record";
import { needsWholeTask, scoreStep } from "./evaluators/one-step";
import { jsonOr, type RecordedRun } from "./evaluators/stand-in";
import { addModelSpend, holdModelSpend, type ModelSpendDeps } from "./model";
import type { HarnessDb } from "./queries";
import { type HarnessRunRow, harnessEvaluations } from "./schema";
import type { TrainerEvaluation } from "./trainer";
import type { CaseScore, HarnessCase } from "./types";
import { caseScoreOf, variantScoreOf } from "./variant-score";

/**
 * Scores the answers that the traces already hold, with the scorers of the run. It costs a judge
 * call and no agent answer. Each case is scored one time in a run.
 *
 * A recorded answer comes from the real agent, and the answer of a candidate can come from the
 * stand-in agent. So these scores only find failures and choose cases. The arms always run the
 * baseline again beside the candidate.
 */

export type RecordedDeps = ModelSpendDeps & {
  recordings(projectId: string, turnIds: readonly string[]): Promise<Map<string, RecordedRun>>;
  judge: JudgeDeps;
};

/** The key of its row. The key of a new scoring is a hash, so the two never meet. */
const KEY = "recorded:";
/** Held in the daily budget while the judges of one case answer. */
const CASE_HOLD_USD = 0.05;
/** The tokens that a judge call can use on top of its text. */
const JUDGE_OVERHEAD_TOKENS = 2_000;
/** No case starts after this: the next job scores the rest. */
const SLICE_MS = 45_000;
const CONCURRENCY = 4;
const NO_ANSWER = "The trace has no recorded answer.";
const NO_RUN = "The recorded run is not stored any more.";

export async function scoreRecordedAnswers(
  run: HarnessRunRow,
  cases: readonly HarnessCase[],
  scorers: readonly EvalScorer[],
  deps: RecordedDeps,
): Promise<TrainerEvaluation> {
  const deadline = deps.now().getTime() + SLICE_MS;
  const kept = await keptScores(run.id, deps.db);
  const open = cases.filter(({ id }) => !kept.has(id));
  let hasMoney = true;
  const lane = async () => {
    while (hasMoney && deps.now().getTime() < deadline) {
      const next = open.shift();
      if (!next) return;
      if (!(await holdModelSpend(run, CASE_HOLD_USD, deps))) {
        hasMoney = false;
        return;
      }
      const spent = { usd: 0 };
      try {
        kept.set(next.id, await scoreCase(run, next, scorers, metered(deps.judge, spent), deps));
      } finally {
        await addModelSpend(run.id, spent.usd - CASE_HOLD_USD, deps);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, lane));
  const scores = cases.flatMap(({ id }) => kept.get(id) ?? []);
  // With no time or no money left, a later job goes on: the scores until now are kept.
  if (scores.length < cases.length) return { status: "pending" };
  return { status: "scored", score: variantScoreOf(scores, []) };
}

async function scoreCase(
  run: HarnessRunRow,
  one: HarnessCase,
  scorers: readonly EvalScorer[],
  judge: JudgeDeps,
  deps: RecordedDeps,
): Promise<CaseScore> {
  const recorded = (await deps.recordings(run.projectId, [one.id])).get(one.id);
  // The stand-in agent runs one step of a long run, so the recorded score is about the same step.
  const step =
    recorded && one.content && run.evaluator === "stand-in" && !needsWholeTask(scorers, one.content)
      ? stepOf(recorded.run, recorded.calls)
      : null;
  const record = recorded && recordOf(one, recorded);
  let score: CaseScore;
  if (step && one.content) {
    score = await scoreStep(run, one.id, one.content, step, step, scorers, judge);
  } else if (!record || !one.content) {
    const reason = one.recordedOutput?.trim() ? NO_RUN : NO_ANSWER;
    const trials = [{ reason, scorers: [] }];
    score = caseScoreOf({ caseId: one.id, result: "invalid", trials, scorers: [], shown: null });
  } else {
    const {
      result,
      invalidReason,
      scorers: results,
    } = await scoreRecord(run, record, one.content, scorers, judge);
    score = caseScoreOf({
      caseId: one.id,
      result,
      trials: [{ reason: invalidReason, scorers: results }],
      scorers,
      shown: { output: one.recordedOutput, toolCalls: record.toolCalls },
    });
  }
  const measured = record ? [{ costUsd: record.costUsd, latencyMs: record.durationMs }] : [];
  await deps.db
    .insert(harnessEvaluations)
    .values({
      projectId: run.projectId,
      runId: run.id,
      key: `${KEY}${one.id}`,
      evaluator: "recorded",
      cases: 1,
      status: "completed",
      score: variantScoreOf([score], measured),
      finishedAt: deps.now(),
    })
    .onConflictDoNothing();
  return score;
}

/** What the scorers read of a recorded run. Null: the trace has no answer. */
function recordOf(one: HarnessCase, { run, calls }: RecordedRun): TrialRecord | null {
  if (!one.recordedOutput?.trim()) return null;
  const recording = readRecording(run, calls);
  const sum = (of: (call: RecordedRun["calls"][number]) => number | null) => {
    const known = calls.map(of).filter((value) => value !== null);
    return known.length > 0 ? known.reduce((total, value) => total + value, 0) : null;
  };
  return {
    output: one.recordedOutput,
    toolCalls: recording
      ? recording.calls.map(({ name, args, result, isError }) => ({
          name,
          arguments: args,
          ...(isError ? { error: result } : { result: jsonOr(result) }),
        }))
      : // Without the text of the model calls, only the names of the tools are known.
        run.steps.flatMap((step) =>
          step.kind === "invoke"
            ? [
                {
                  name: step.targetId,
                  arguments: {},
                  ...(step.outcome === "error" ? { error: "The call failed." } : {}),
                },
              ]
            : [],
        ),
    durationMs: run.durationMs ?? 0,
    costUsd: callTotals(calls).costUsd,
    inputTokens: sum(({ inputTokens }) => inputTokens),
    outputTokens: sum(({ outputTokens }) => outputTokens),
  };
}

async function keptScores(runId: string, db: HarnessDb): Promise<Map<string, CaseScore>> {
  const rows = await db
    .select({ score: harnessEvaluations.score })
    .from(harnessEvaluations)
    .where(and(eq(harnessEvaluations.runId, runId), like(harnessEvaluations.key, `${KEY}%`)));
  return new Map(rows.flatMap(({ score }) => score?.cases ?? []).map((one) => [one.caseId, one]));
}

/** The same judge, and what it cost Ratel. A call that throws may be charged, so its most counts. */
function metered(deps: JudgeDeps, spent: { usd: number }): JudgeDeps {
  return {
    ...deps,
    judge: {
      async judgeFor(subject) {
        const judge = await deps.judge.judgeFor(subject);
        if (judge?.payer !== "ratel") return judge;
        return {
          ...judge,
          async ask(request) {
            const most = Buffer.byteLength(JSON.stringify(request), "utf8") + JUDGE_OVERHEAD_TOKENS;
            let tokens = most;
            try {
              const reply = await judge.ask(request);
              tokens = reply.inputTokens;
              return reply;
            } finally {
              spent.usd += tokens * judge.usdPerInputToken;
            }
          },
        };
      },
    },
  };
}
