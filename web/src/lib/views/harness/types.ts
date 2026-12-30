import type { CaseContent } from "@/lib/views/evals/domain/case";

/** Who starts a round when no person does. */
export const HARNESS_ACTOR = "system:harness";

/** The words of the Harness optimizer that its tables, its pipeline and its methods share. */

/** `gepa` edits the prompt. `ace` builds a playbook of lessons. */
export type HarnessMethodId = "gepa" | "ace";
export type CandidateKind = "prompt" | "playbook";
/** The agent as it is, and the candidate of the run, named by its kind. */
export type ArmName = "baseline" | CandidateKind;
/**
 * What scores a variant. `sandbox`: the project's own agent. `stand-in`: Ratel's agent, with the
 * prompt, the tools and the model of the traces.
 */
export type EvaluatorKind = "sandbox" | "stand-in";

/** One lesson. The counters say how often it helped or harmed a run that had it: ACE does not count yet, so they are 0. */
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
  /**
   * The saved hard cases of the part, which guard against forgetting. They are frozen in the dataset
   * of the run too. No method reads them. Absent on an older run.
   */
  saved?: SplitCase[];
};

/**
 * What an evaluation runs in place of the baseline. Null is the part that was live when the run
 * started, not "none": a playbook with no items is an agent with no playbook.
 */
export type HarnessVariant = {
  prompt: { text: string } | null;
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
  /** The tool calls of the same trial, cut (`toolCallsText`). Null: not known. */
  toolCalls: string | null;
  /** What each eval rule said. Absent on older scores. */
  rules?: RuleResult[];
};
export type RuleResult = { name: string; status: "pass" | "fail" | "not_scored"; reason: string };

/** The result of a case in an arm. It has no text, so everyone may read it. */
export type CaseResult = Pick<CaseScore, "caseId" | "result">;

/**
 * One version of the agent in a measurement: the new version of `parts`, and the old version of the
 * other part.
 */
export type StoredVersion = {
  parts: CandidateKind[];
  /** What scored it: see `harness_arm_results.score_key`. */
  scoreKey: string;
  /** The scores that an earlier run has with the same key. The other cases are scored now. */
  reused: CaseResult[];
  /** All its cases. Null: not scored yet. */
  results: CaseResult[] | null;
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
  /** The mean tokens of one answer of the agent. Null or absent: not known. */
  inputTokens?: number | null;
  outputTokens?: number | null;
  cases: CaseScore[];
  /** Set when the stand-in agent made the score. */
  standIn?: StandInFacts;
};

/** How far a score of the stand-in agent can be trusted. */
export type StandInFacts = {
  /** The models that ran the cases. */
  models: string[];
  /** The models of the traces that Ratel could not run, so another one took their place. */
  replacedModels: string[];
  /**
   * How often the baseline took the recorded path. A batch of the training has it only for the
   * baseline; each arm of a run has it.
   */
  fidelity: { matched: number; total: number } | null;
  /** The share of the tool answers that a model made up, because no recording had them. Null: no tool ran. */
  madeUpShare: number | null;
  /** False: no prompt is known, not from the traces and not from the Catalog, so the agent ran without its real one. */
  promptRecorded: boolean;
  /**
   * The cases that were scored on one step of a long task. Such a score says that the next action is
   * better, not that the whole task succeeds. Absent on older results.
   */
  oneStep?: { cases: number; of: number };
  /** The cases whose trace is older than the live prompt or playbook, which the agent ran with. */
  olderTraces?: number;
  notes: string[];
};

/** The tokens of one answer of the agent, over all its model calls. */
export type Tokens = { input: number; output: number };

/** One case that the stand-in agent ran. */
export type StandInCase = {
  score: CaseScore;
  costUsd: number | null;
  latencyMs: number | null;
  /** What the model calls of the agent used. Absent on a case that did not run, and on an older one. */
  tokens?: Tokens;
  /** Null when the case could not run. */
  replay: {
    model: string;
    replacedModel: string | null;
    tookRecordedPath: boolean;
    toolAnswers: number;
    madeUpAnswers: number;
    /** The recorded prompt does not have the prompt of the run: the candidate took its whole place. */
    replacedWholePrompt: boolean;
    /** The same, with no candidate: the recorded prompt stayed, so it can be another one than the live one. */
    keptOtherPrompt?: boolean;
    /** The recorded prompt or playbook is not the one of this variant. */
    changedSystem?: boolean;
    /** `long-in-full`: one step of it was enough to run, but not enough to score. */
    extent: "full" | "one-step" | "long-in-full";
  } | null;
};

/** What an evaluator started, so a later job reads it. */
export type EvaluationRef = SandboxRef | StandInRef;
export type SandboxRef = {
  experimentId: string;
  /** The prompt version that its agent reads. */
  promptVersionId: string;
  /**
   * How many of the cases have started: the first ones of the list. The list of an arm grows with each
   * look of the test, and the new cases get an eval run of their own. Absent: all of them.
   */
  cases?: number;
  /** The eval runs of the looks before this one. */
  earlier?: string[];
};
/** The cases that the stand-in agent ran until now. A later job runs the rest. */
export type StandInRef = { standIn: StandInCase[] };

export type MethodProgress = {
  phase: "training" | "done" | "failed";
  steps: number;
  /** The method's own state; absent before `setup`. */
  state?: unknown;
  /** The failures in a row. The method ends after a few. */
  errors?: number;
  /** Why it failed, or why it ended with no candidate. */
  message?: string;
  /** It ended before it could learn from its cases, so the next round reads them again. */
  unread?: true;
  /** Its candidate is there to read, but the test could not tell if it helps: `message` says why. */
  untested?: true;
};
