import { armRuns, scoreArms } from "./arms";
import { scoreBatch } from "./batches";
import { checkSandboxBudget, type SandboxBudget } from "./budget";
import { type CasesDeps, loadHarnessCases, prepareCases, prepareMeasuredCases } from "./cases";
import { chooseEvaluator, type EvaluatorDeps, evaluatorOf, runScorers } from "./evaluator";
import { scoreVersions } from "./measure";
import { servedTexts } from "./queries";
import { olderAnswersNote, scoreRecordedAnswers } from "./recorded-answers";
import type { HarnessDeps } from "./run";
import { partOfRun, promptBase } from "./run-part";

/** Puts the cases, the evaluator, the budget and the arms together as the parts of a run. */

export type PipelineParts = EvaluatorDeps &
  SandboxBudget &
  Pick<CasesDeps, "datasets"> &
  Pick<HarnessDeps, "now" | "methods" | "complete">;

export function createHarnessDeps(parts: PipelineParts): HarnessDeps {
  const { db, now, methods, complete, datasets } = parts;
  return {
    db,
    now,
    methods,
    complete,
    async prepare(run) {
      const chosen = await chooseEvaluator(run, parts);
      if (!chosen.ok) return chosen;
      const { evaluator, evalId, rules } = chosen;
      const notes = [...chosen.notes];
      const found = await evaluatorOf({ ...run, evaluator, evalId, rules }, parts);
      if (!found.ok) return found;
      const prepared = run.kind === "measurement" ? prepareMeasuredCases : prepareCases;
      const cases = await prepared(run, { db, datasets, traces: parts.experiments.traces });
      if (!cases.ok) return cases;
      notes.push(...cases.notes);
      const { datasetId, split } = cases;
      if (!datasetId) {
        const message = "The cases have no captured text, so the agent cannot run them.";
        return { ok: false, code: "no_content_access", message };
      }
      const inspected = await found.evaluator.inspect?.(split);
      if (inspected && !inspected.ok) return inspected;
      if (inspected) notes.push(...inspected.notes);
      const systems = inspected ? [...inspected.systems.values()] : null;
      const promptRecorded = systems?.some((system) => system?.trim()) ?? null;
      if (run.kind === "measurement") {
        return {
          ok: true,
          change: { evaluator, evalId, rules, datasetId, split, promptRecorded, notes },
        };
      }
      const part = partOfRun(run);
      if (!part) throw new Error("the harness run has no part");
      // A text that a person put live is known: older traces can still have the one before it.
      const known = run.promptName ?? (run.baseText ? "the copied prompt" : null);
      const base = promptBase(part, known, systems);
      if (!base.ok) return base;
      const { baseText, note } = base;
      if (note) notes.push(note);
      const live = { ...run, baseText: baseText ?? run.baseText };
      const learnFrom = [...split.train, ...split.validation].map(({ id }) => id);
      const older = await olderAnswersNote(live, learnFrom, await servedTexts(live, db), {
        recordings: parts.standIn.recordings,
      });
      if (older) notes.push(older);
      // The training starts sandbox runs too: a run whose arms do not fit starts none.
      const needed = armRuns(found.evaluator, split.test.length);
      const budget = await checkSandboxBudget(run, "The arms of the run need", needed, parts);
      if (!budget.ok) return budget;
      return {
        ok: true,
        change: {
          evaluator,
          evalId,
          rules,
          datasetId,
          split,
          ...(baseText === undefined ? {} : { baseText }),
          promptRecorded,
          notes,
        },
      };
    },
    loadCases: (run) => loadHarnessCases(run, { datasets }),
    async scoreRecorded(run, cases) {
      const found = await runScorers(run, parts);
      if (!found.ok) return { status: "refused", message: found.message };
      const { recordings, dailyBudgetUsd } = parts.standIn;
      const { judge } = parts.experiments;
      return scoreRecordedAnswers(run, cases, found.scorers, {
        db,
        now,
        dailyBudgetUsd,
        recordings,
        judge,
      });
    },
    async evaluate(run, cases, variant, options) {
      const found = await evaluatorOf(run, parts);
      if (!found.ok) return { status: "refused", message: found.message };
      const { evaluator } = found;
      return scoreBatch(run, cases, variant, { ...parts, evaluator }, options);
    },
    async scoreVersions(run, cases) {
      const found = await evaluatorOf(run, parts);
      if (!found.ok) return found;
      return scoreVersions(run, cases, { ...parts, evaluator: found.evaluator });
    },
    async scoreArms(run, candidate, cases) {
      const found = await evaluatorOf(run, parts);
      if (!found.ok) return found;
      return scoreArms(run, candidate, cases, { ...parts, evaluator: found.evaluator });
    },
  };
}
