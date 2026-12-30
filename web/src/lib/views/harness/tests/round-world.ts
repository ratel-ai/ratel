import assert from "node:assert/strict";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { scoreArms } from "../arms";
import { loadHarnessCases, prepareCases } from "../cases";
import type { HarnessEvaluator } from "../evaluator";
import type { HarnessDb } from "../queries";
import type { HarnessDeps } from "../run";
import type { HarnessTrainer, Proposal } from "../trainer";
import type { CandidateKind, HarnessCase, HarnessVariant } from "../types";
import { variantScoreOf } from "../variant-score";
import { dummyTrainer, harnessTraces, methodsWith, type Seen } from "./test-support";

/** What the next round does. The text is the new prompt, or the one lesson of the new playbook. */
export type NextRound = { breaks: boolean; hasModel: boolean; text: string };

/** A round on real cases, where only the agent and the method are fakes. */
export function roundDeps(db: HarnessDb, next: NextRound, saw: Seen): HarnessDeps {
  const datasets = createDrizzleDatasetStore(db);
  const lesson = { id: "a", text: "Look up the order.", helpful: 0, harmful: 0 };
  const trainer = (kind: CandidateKind): HarnessTrainer => ({
    method: kind === "prompt" ? "gepa" : "ace",
    kind,
    setup: () => null,
    async propose(state, context) {
      if (next.breaks) throw new Error("the method broke");
      if (!next.hasModel) return { next: "end", state, reason: "No model." };
      const proposal: Proposal =
        kind === "prompt"
          ? { kind, text: next.text }
          : { kind, playbook: { items: [{ ...lesson, text: next.text }] } };
      return dummyTrainer("gepa", proposal, saw).propose(null, context);
    },
  });
  /** The agent as it is fails each case, and a candidate passes each one. */
  const scoreOf = (cases: readonly HarnessCase[], { prompt: text, playbook }: HarnessVariant) =>
    variantScoreOf(
      cases.map(({ id }) => ({
        caseId: id,
        result: text || playbook ? "pass" : "fail",
        reasons: [],
        output: null,
        toolCalls: null,
      })),
      [],
    );
  const evaluator: HarnessEvaluator = {
    kind: "sandbox",
    sandboxRuns: () => 0,
    scoreKey: async () => "key",
    evaluate: async ({ cases, variant }) => ({
      status: "completed",
      score: scoreOf(cases, variant),
    }),
  };
  return {
    db,
    now: () => new Date(),
    methods: methodsWith({ gepa: trainer("prompt"), ace: trainer("playbook") }),
    async prepare(run) {
      const cases = await prepareCases(run, { db, datasets, traces: harnessTraces() });
      if (!cases.ok) return cases;
      const { datasetId, split, notes } = cases;
      return { ok: true, change: { evaluator: "sandbox", datasetId, split, notes } };
    },
    loadCases: (run) => loadHarnessCases(run, { datasets }),
    scoreRecorded: async (_run, cases) => ({
      status: "scored",
      score: scoreOf(cases, { prompt: null, playbook: null }),
    }),
    evaluate: async (_run, cases, variant) => ({
      status: "scored",
      score: scoreOf(cases, variant),
    }),
    complete: async () => assert.fail("the method calls no model"),
    scoreVersions: async () => assert.fail("no measurement"),
    scoreArms: (run, candidate, cases) =>
      scoreArms(run, candidate, cases, {
        db,
        evaluator,
        limits: { check: async () => assert.fail("no sandbox runs") },
        runsToday: async () => 0,
      }),
  };
}
