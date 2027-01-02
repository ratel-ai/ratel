import type { ScorerDraft } from "@/lib/views/scorers/types";

export type SuggestedScorer = { id: string; name: string; detail: string; draft: ScorerDraft };

/**
 * The scorer of the setup's watch card: a judge of the answer when a model can read the runs, else
 * a check that needs no model.
 */
export function suggestedScorer(readable: boolean): SuggestedScorer {
  return readable ? ANSWERS : NO_ERRORS;
}

const EVERY_TRACE = { filter: {}, tasks: null, enabled: true } as const;

const ANSWERS: SuggestedScorer = {
  id: "answers",
  name: "Answers the request",
  detail: "A model checks the agent did what was asked.",
  draft: {
    ...EVERY_TRACE,
    name: "Answers the request",
    kind: "judge",
    config: {
      prompt:
        "Did the agent do what the user asked, without making anything up? Pass if it did, fail if it did not.",
      output: "boolean",
    },
    // A judge calls a model on each trace it takes: a share of them is enough to start.
    sampleRate: 20,
  },
};

const NO_ERRORS: SuggestedScorer = {
  id: "no-errors",
  name: "Runs without errors",
  detail: "Fails a run that ends in an error.",
  draft: {
    ...EVERY_TRACE,
    name: "Runs without errors",
    kind: "check",
    config: { path: "error", op: "eq", value: false },
    sampleRate: 100,
  },
};
