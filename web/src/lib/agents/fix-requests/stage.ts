/**
 * Where a fix stands in its work, and what a person must do about it (RTL-2302). Pure: the stage
 * comes from what the fix tables already hold (its draft, its latest evals, its decisions, its
 * shipments and its archive), so Improvements, the cards and MCP read the same answer.
 *
 * - `archived` wins over everything.
 * - `shipped` and `measuring` come only from a recorded shipment. An approval, or an open pull
 *   request, is `applying`: it is never shipped.
 * - `handed_off` once a person handed the fix to their own coding agent (they copied its prompt).
 *   Ratel applies nothing then, so it is not `applying`. It stays `handed_off` until a shipment is
 *   recorded (`mark_fix_shipped`); then it is `shipped` or `measuring`, as any other fix.
 * - `testing` while an eval waits or runs. `ready` only when every latest eval says `better` and
 *   none is stale. `revising` when an eval failed or did not show a gain: the agent can try again.
 * - `blocked` when a person must give something that the agent cannot get: the budget to draft
 *   the change, or runs to test it on. Keep this list small and explicit.
 * - `drafted` otherwise: the change exists and is not tested yet.
 *
 * - a prompt edit with a sandbox test (RTL-2304) takes its stage from the test: `testing` while it
 *   runs; `ready` only when every gate passes (verified versions, current inputs, enough cases, no
 *   regression); `blocked` when a person must act (a refused budget or permission, no eval, runs
 *   that used the code fallback, too few cases); `revising` on a regression; `drafted` when the test
 *   is out of date and a new one starts. Each failed gate is its own attention item.
 *
 * A request to a person exists only for `ready` and `blocked` (give input). A ready fix that Ratel
 * applies itself asks for an approval. Any other ready fix asks the person to hand it to their own
 * coding agent (`handoff`): Ratel cannot apply it, so there is nothing to approve.
 */

export type FixStage =
  | "drafted"
  | "testing"
  | "revising"
  | "blocked"
  | "ready"
  | "applying"
  | "handed_off"
  | "shipped"
  | "measuring"
  | "archived";

export const FIX_STAGES: readonly FixStage[] = [
  "drafted",
  "testing",
  "revising",
  "blocked",
  "ready",
  "applying",
  "handed_off",
  "shipped",
  "measuring",
  "archived",
];

export type DraftStatus = "drafting" | "ready" | "budget_refused" | "failed";

/** The latest eval of the fix: its own eval set's, or one task's simulation. */
export type EvalResult = {
  id: string;
  status: "queued" | "running" | "completed" | "failed";
  /** `better`, `same`, `worse`, `too-few`, `unsupported` or `unreliable`; null before it ends. */
  verdict: string | null;
  /** The inputs changed after it ran. */
  stale: boolean;
};

export type StageInput = {
  archived: boolean;
  /** The fix's latest draft, when it has one. */
  draft: { id: string; status: DraftStatus } | null;
  evals: readonly EvalResult[];
  /** A person approved the fix as it is now (a resolved `approve` request on the current key). */
  approved: boolean;
  /**
   * A person handed the fix, as it is now, to their own coding agent (a resolved `handoff` request
   * on the current key).
   */
  handedOff: boolean;
  /** A shipment of the fix is recorded. */
  shipped: boolean;
  /** A measure after the shipment waits or runs. */
  measuring: boolean;
  /** A prompt edit's own state (RTL-2303); absent for every other fix. */
  prompt?: {
    /** The live Catalog prompt moved past the version the change was drafted on. */
    baseMoved: boolean;
    /** A pull request with the change is open. */
    pullRequestOpen: boolean;
    /** Why the change cannot be applied without a person (no repository link, no write access). */
    blockedReason: string | null;
    budgetRefused: boolean;
  };
  /** A prompt edit's sandbox test (RTL-2304); absent for every fix that has none. */
  test?: TestFacts;
};

/** A fix test as the stage reads it (`views/fix-tests/domain/result.ts`). */
export type TestFacts = {
  state: "none" | "running" | "refused" | "done";
  passed: boolean;
  gates: readonly { code: string; ok: boolean; text: string }[];
  /** What happens next, or what a person must do. */
  nextAction: string;
};

export type AttentionCode =
  | "not_tested"
  | "drafting"
  | "eval_stale"
  | "eval_running"
  | "eval_failed"
  | "eval_no_gain"
  | "draft_failed"
  | "draft_budget"
  | "eval_too_few"
  | "eval_unsupported"
  | "prompt_base_moved"
  | "apply_blocked"
  | "test_running"
  | "test_refused"
  | "test_no_eval"
  | "test_versions"
  | "test_coverage"
  | "test_regressed"
  | "test_no_gain"
  | "test_stale";

/** One thing that stands between the fix and `ready`, in words for a person. */
export type Attention = { code: AttentionCode; text: string };

export type StageResult = { stage: FixStage; attention: Attention[] };

export type RequestDecision = "approve" | "input" | "handoff";

/** What a ready fix asks of a person: an approval (Ratel applies it) or a hand-off. */
export type ReadyDecision = Extract<RequestDecision, "approve" | "handoff">;

export type RequestNeed = { decision: RequestDecision; question: string };

const TEXT: Record<AttentionCode, string> = {
  not_tested: "No eval has tested this fix yet.",
  drafting: "The change is being drafted.",
  eval_stale: "The eval results are out of date: the eval set changed after the last run.",
  eval_running: "An eval of the fix is running.",
  eval_failed: "The last eval of the fix failed.",
  eval_no_gain: "The last eval did not show that the fix is better.",
  draft_failed: "Drafting the change failed.",
  draft_budget:
    "Drafting the change was refused by the daily model budget. Raise the budget or write the change by hand.",
  eval_too_few: "Too few past runs to test the fix. Add runs to its eval set.",
  eval_unsupported:
    "The eval cannot simulate this change. Test it another way and report the result.",
  prompt_base_moved:
    "The live prompt changed since this draft. Draft the change again on the live version.",
  apply_blocked: "The change cannot be applied.",
  test_running: "The sandbox test of the fix is running.",
  test_refused: "The sandbox test of the fix was refused.",
  test_no_eval: "No sandbox eval covers the prompt.",
  test_versions: "The test runs did not read the expected prompt versions.",
  test_coverage: "The test compared too few cases.",
  test_regressed: "A case regressed in the test.",
  test_no_gain: "No case went from fail to pass in the test.",
  test_stale: "The fix or its eval changed after the test. A new test starts.",
};

/** The attention item of each failed test gate, and whether a person must act on it. */
const GATE_ATTENTION: Record<string, { code: AttentionCode; blocks: boolean }> = {
  versions: { code: "test_versions", blocks: true },
  coverage: { code: "test_coverage", blocks: true },
  regressions: { code: "test_regressed", blocks: false },
  gain: { code: "test_no_gain", blocks: false },
};

/**
 * The sources of the fixes that Ratel applies itself once a person approves them: a prompt edit
 * (RTL-2303), published as a Catalog version or opened as a pull request on an explicit act. Every
 * other ready fix goes to the person's coding agent.
 */
const APPLIED_BY_RATEL: ReadonlySet<string> = new Set<string>(["prompt"]);

const NO_GAIN = new Set(["same", "worse", "unreliable"]);
const NEEDS_RUNS = new Set(["too-few"]);
const UNSUPPORTED = new Set(["unsupported"]);

/** The fix's stage and what keeps it from `ready`. */
export function fixStage(input: StageInput): StageResult {
  if (input.archived) return { stage: "archived", attention: [] };
  if (input.shipped) return { stage: input.measuring ? "measuring" : "shipped", attention: [] };
  if (input.handedOff) return { stage: "handed_off", attention: [] };
  if (input.approved || input.prompt?.pullRequestOpen) return { stage: "applying", attention: [] };
  if (input.prompt?.blockedReason) {
    return {
      stage: "blocked",
      attention: [{ code: "apply_blocked", text: input.prompt.blockedReason }],
    };
  }
  if (input.prompt?.budgetRefused) return { stage: "blocked", attention: [say("draft_budget")] };
  if (input.prompt?.baseMoved) return { stage: "revising", attention: [say("prompt_base_moved")] };
  if (input.test) return testStage(input.test);

  const { evals, draft } = input;
  if (evals.some((run) => run.status === "queued" || run.status === "running")) {
    return { stage: "testing", attention: [say("eval_running")] };
  }
  if (draft?.status === "drafting") return { stage: "drafted", attention: [say("drafting")] };

  const completed = evals.filter((run) => run.status === "completed");
  const blocked: Attention[] = [];
  if (draft?.status === "budget_refused") blocked.push(say("draft_budget"));
  if (completed.some((run) => NEEDS_RUNS.has(run.verdict ?? ""))) blocked.push(say("eval_too_few"));
  if (completed.some((run) => UNSUPPORTED.has(run.verdict ?? "")))
    blocked.push(say("eval_unsupported"));
  if (blocked.length > 0) return { stage: "blocked", attention: blocked };

  const revising: Attention[] = [];
  if (draft?.status === "failed") revising.push(say("draft_failed"));
  if (evals.some((run) => run.status === "failed")) revising.push(say("eval_failed"));
  if (completed.some((run) => NO_GAIN.has(run.verdict ?? "") || run.verdict === null))
    revising.push(say("eval_no_gain"));
  if (revising.length > 0) return { stage: "revising", attention: revising };

  if (evals.length === 0) return { stage: "drafted", attention: [say("not_tested")] };
  // Ready only on a known gain: any other verdict, also one added later, is not a gain.
  if (!completed.every((run) => run.verdict === "better")) {
    return { stage: "revising", attention: [say("eval_no_gain")] };
  }
  if (evals.some((run) => run.stale)) return { stage: "drafted", attention: [say("eval_stale")] };
  return { stage: "ready", attention: [] };
}

/** What a ready fix of this source asks: `approve` when Ratel applies it, else `handoff`. */
export function readyDecisionOf(source: string): ReadyDecision {
  return APPLIED_BY_RATEL.has(source) ? "approve" : "handoff";
}

/**
 * What a person must decide about the fix now; null when the work goes on without one. `ready`
 * says what a ready fix asks (`readyDecisionOf`).
 */
export function requestNeed(result: StageResult, ready: ReadyDecision): RequestNeed | null {
  if (result.stage === "ready" && ready === "handoff") {
    return {
      decision: "handoff",
      question:
        "The evals say this fix is better. Hand it to your coding agent: copy its prompt into Claude Code, Cursor or another coding agent.",
    };
  }
  if (result.stage === "ready") {
    return {
      decision: "approve",
      question: "The tests say this fix is better. Approve it to apply it, or reject it.",
    };
  }
  if (result.stage === "blocked") {
    return {
      decision: "input",
      question: result.attention.map((item) => item.text).join(" "),
    };
  }
  return null;
}

/** The stage of a fix from its sandbox test. */
function testStage(test: TestFacts): StageResult {
  if (test.state === "running") return { stage: "testing", attention: [say("test_running")] };
  if (test.state === "refused") {
    return { stage: "blocked", attention: [{ code: "test_refused", text: test.nextAction }] };
  }
  if (test.state === "none") {
    return { stage: "blocked", attention: [{ code: "test_no_eval", text: test.nextAction }] };
  }
  if (test.passed) return { stage: "ready", attention: [] };
  const failed = test.gates.filter((gate) => !gate.ok);
  if (failed.some((gate) => gate.code === "inputs")) {
    return { stage: "drafted", attention: [say("test_stale")] };
  }
  const attention: Attention[] = failed.map((gate) => ({
    code: GATE_ATTENTION[gate.code]?.code ?? "test_versions",
    text: gate.text,
  }));
  const blocks = failed.some((gate) => GATE_ATTENTION[gate.code]?.blocks ?? true);
  return { stage: blocks ? "blocked" : "revising", attention };
}

function say(code: AttentionCode): Attention {
  return { code, text: TEXT[code] };
}
