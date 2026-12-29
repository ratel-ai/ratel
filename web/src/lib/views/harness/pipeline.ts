import { armsOf, scoreArms } from "./arms";
import { scoreBatch } from "./batches";
import { checkSandboxBudget, type SandboxBudget } from "./budget";
import { type CasesDeps, loadHarnessCases, prepareCases } from "./cases";
import { chooseEvaluator, type EvaluatorDeps, evaluatorOf } from "./evaluator";
import type { HarnessDeps } from "./run";
import type { HarnessRunRow } from "./schema";

/** Puts the cases, the evaluator, the budget and the arms together as the parts of a run. */

export type PipelineParts = EvaluatorDeps &
  SandboxBudget &
  Pick<CasesDeps, "datasets"> &
  Pick<HarnessDeps, "now" | "methods" | "complete">;

export function createHarnessDeps(parts: PipelineParts): HarnessDeps {
  const { db, now, methods, complete, datasets } = parts;
  const kindsOf = (run: HarnessRunRow) => run.methods.map((id) => methods[id].kind);
  return {
    db,
    now,
    methods,
    complete,
    async prepare(run) {
      const chosen = await chooseEvaluator(run, parts);
      if (!chosen.ok) return chosen;
      const { evaluator, evalId } = chosen;
      const notes = [...chosen.notes];
      const found = await evaluatorOf({ ...run, evaluator, evalId }, parts);
      if (!found.ok) return found;
      const cases = await prepareCases(run, { db, datasets, traces: parts.experiments.traces });
      if (!cases.ok) return cases;
      const { datasetId, split } = cases;
      if (!datasetId) {
        const message = "The cases have no captured text, so the agent cannot run them.";
        return { ok: false, code: "no_content_access", message };
      }
      const inspected = await found.evaluator.inspect?.(split);
      if (inspected && !inspected.ok) return inspected;
      if (inspected) notes.push(...inspected.notes);
      const promptRecorded = inspected?.promptRecorded ?? null;
      const ran = run.methods.filter(
        (id) => promptRecorded !== false || methods[id].kind !== "prompt",
      );
      if (promptRecorded === false) {
        const why = "The traces have no system prompt, so there is no prompt to improve";
        if (ran.length === 0) return { ok: false, code: "no_system_prompt", message: `${why}.` };
        const left = run.methods.filter((id) => !ran.includes(id)).map((id) => methods[id].name);
        if (left.length > 0) notes.push(`${why}: ${left.join(", ")} did not run.`);
      }
      // The training starts sandbox runs too: a run whose arms do not fit starts none.
      const needed = armsOf(kindsOf(run)).length * found.evaluator.sandboxRuns(split.test.length);
      const budget = await checkSandboxBudget(run, "The arms of the run need", needed, parts);
      if (!budget.ok) return budget;
      return {
        ok: true,
        change: { evaluator, evalId, datasetId, split, methods: ran, promptRecorded, notes },
      };
    },
    loadCases: (run) => loadHarnessCases(run, { datasets }),
    async evaluate(run, cases, variant) {
      const found = await evaluatorOf(run, parts);
      if (!found.ok) return { status: "refused", message: found.message };
      const { evaluator } = found;
      return scoreBatch(run, cases, variant, { ...parts, evaluator, kinds: kindsOf(run) });
    },
    async scoreArms(run, candidates, cases) {
      const found = await evaluatorOf(run, parts);
      if (!found.ok) return found;
      return scoreArms(run, candidates, cases, { ...parts, evaluator: found.evaluator });
    },
  };
}
