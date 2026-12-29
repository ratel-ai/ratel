import type { CaseContent } from "@/lib/views/evals/domain/case";

/** The words of the Harness optimizer that its tables, its pipeline and its methods share. */

/** `gepa` rewrites the prompt. `ace` builds a playbook of lessons. */
export type HarnessMethodId = "gepa" | "ace";
export type CandidateKind = "prompt" | "playbook";
export type ArmName = "baseline" | "prompt" | "playbook" | "both";
/** What scores a variant: today the project's own agent in a sandbox. */
export type EvaluatorKind = "sandbox";

/** One lesson, and how often it helped or harmed a run that had it. */
export type PlaybookItem = { id: string; text: string; helpful: number; harmful: number };
export type Playbook = { items: PlaybookItem[] };

/**
 * A closed turn as a case. `content` is the frozen input that an evaluator runs: null when the
 * project does not let Ratel read captured text, and then a case has only what is here.
 */
export type HarnessCase = {
  /** The turn. */
  id: string;
  sessionId: string;
  endedAt: Date;
  /** The run had an error, or it searched and used nothing. */
  failed: boolean;
  /** Its row in the eval dataset of the run. */
  evalCaseId: string | null;
  content: CaseContent | null;
  /** What the agent answered then. */
  recordedOutput: string | null;
};

/** A case as the split keeps it: no text. */
export type SplitCase = Pick<HarnessCase, "id" | "sessionId" | "failed" | "evalCaseId"> & {
  endedAt: string;
};
export type StoredSplit = {
  seed: string;
  train: SplitCase[];
  validation: SplitCase[];
  test: SplitCase[];
};

/**
 * What an evaluation runs in place of the baseline. Null is the baseline's own part. `versionId`
 * is the stored version of the text, when it has one.
 */
export type HarnessVariant = {
  prompt: { text: string; versionId?: string } | null;
  playbook: Playbook | null;
};

export type CaseScore = {
  caseId: string;
  /** `invalid`: no trial of the case could be scored. */
  result: "pass" | "fail" | "invalid";
  /** Why, in the words of the scorers and of the agent's own error. */
  reasons: string[];
  /** What the agent answered, cut. */
  output: string | null;
};

export type VariantScore = {
  passed: number;
  failed: number;
  invalid: number;
  /** Passed ÷ (passed + failed). Null when no case is valid. */
  passRate: number | null;
  /** The mean of one trial, over the trials that reported it. Null, never 0, when none did. */
  costUsd: number | null;
  latencyMs: number | null;
  cases: CaseScore[];
};

/** What an evaluator started, so a later job reads it. */
export type EvaluationRef = {
  experimentId: string;
  /** A prompt version made for this evaluation only: it goes when the evaluation ends. */
  temporaryVersionId: string | null;
};

export type MethodProgress = {
  phase: "training" | "done" | "failed";
  steps: number;
  /** The method's own state; absent before `setup`. */
  state?: unknown;
  /** The failures in a row. The method ends after a few. */
  errors?: number;
  /** Why it failed. */
  message?: string;
};
