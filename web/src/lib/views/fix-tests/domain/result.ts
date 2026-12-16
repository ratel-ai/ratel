import type { ComparedCase, CompareRefusal, Comparison } from "@/lib/views/evals/domain/compare";
import type { TrialResult } from "@/lib/views/evals/domain/score";

/**
 * The result of a fix test (RTL-2304), pure. A fix test runs one sandbox eval two times on the
 * same cases: the baseline with the prompt version the fix was drafted on, the candidate with the
 * proposed version. Each run pins its version; the agent-config reads of its trials say what it
 * really used. The fix is ready for a person only when every gate passes:
 *
 * - `versions`: each trial run of each side read the prompt from Ratel, at its pinned version. A
 *   run that read nothing used the code fallback, so the two sides may have run the same text.
 * - `inputs`: the test is of the fix and the eval as they are now (its test key).
 * - `coverage`: at least `MIN_TEST_CASES` cases were compared with a valid result on both sides.
 * - `regressions`: no case went from pass to fail, and no case that passed on the baseline lost
 *   every valid trial on the candidate (a candidate that breaks the agent is a regression).
 * - `gain`: at least one case went from fail to pass. A read of the config does not prove that the
 *   agent uses the prompt: with no changed case, the eval may not exercise it at all.
 *
 * A test result never publishes and never approves: the reviewer decides.
 */

/**
 * The fewest cases a test must compare. Five valid cases on both sides is the smallest sample in
 * which one regressed case is still visible next to the fixed ones; fewer says too little.
 */
export const MIN_TEST_CASES = 5;

/** A fix test as it is stored. */
export type TestRecord = {
  id: string;
  /** The fix's version key, the eval and its version when the test started (`testKeyOf`). */
  testKey: string;
  status: "running" | "refused" | "completed";
  /** Why the test did not start: a budget, a permission, no eval. */
  refusal: { code: string; message: string } | null;
  promptName: string;
  evalId: string | null;
  evalName: string | null;
  trials: number;
  baseline: TestSide;
  candidate: TestSide;
};

export type TestSide = {
  /** The pinned `prompt_versions` id. */
  versionId: string;
  /** `v3`, `candidate on v3`. */
  label: string;
  experimentId: string | null;
};

/** The trial runs of one side, with the agent-config reads of each. */
export type SideRuns = {
  state: "running" | "completed";
  runs: {
    trialId: string;
    /** Null: the trial's run did not start. */
    sandboxRunId: string | null;
    reads: {
      ok: boolean;
      prompts: { name: string; versionId: string | null; pinned: boolean }[];
    }[];
  }[];
};

export type GateCode = "versions" | "inputs" | "coverage" | "regressions" | "gain";
export type Gate = { code: GateCode; ok: boolean; text: string };

export type CaseRef = { caseId: string; name: string };

/**
 * One compared case of a done test, with its result on each side (RTL-2306): the card's tick
 * cells and the before and after pass counts. `fixed` and `regressed` as the gates count them.
 */
export type CaseOutcome = CaseRef & {
  change: "fixed" | "regressed" | "unchanged" | "inconclusive";
  before: TrialResult | null;
  after: TrialResult | null;
};

export type FixTestResult = {
  state: "none" | "running" | "refused" | "done";
  /** How the fix was tested, for the panel; null before a test. */
  method: {
    text: string;
    evalId: string | null;
    evalName: string | null;
    promptName: string;
    trials: number;
    baseline: TestSide;
    candidate: TestSide;
  } | null;
  gates: Gate[];
  changed: { fixed: CaseRef[]; regressed: CaseRef[]; unchanged: number; inconclusive: number };
  /** Each case compared on both sides, in the comparison's order; empty before the test is done. */
  cases: CaseOutcome[];
  coverage: { compared: number; required: number };
  /** What happens next, or what a person must do, in one sentence. */
  nextAction: string;
  /** True only when every gate passes. */
  passed: boolean;
  /** Why the test is refused, when it is. */
  refusal: { code: string; message: string } | null;
};

export type TestInput = {
  test: TestRecord | null;
  /** The test key of the fix now. */
  currentKey: string;
  baseline: SideRuns | null;
  candidate: SideRuns | null;
  /** The two sides compared; null while one runs. */
  comparison: Comparison | CompareRefusal | null;
};

const VALID = new Set<ComparedCase["change"]>(["regressed", "improved", "unchanged"]);
/** The cases in both runs with the same scorers: the others are not compared. */
const SHARED = new Set<ComparedCase["change"]>([...VALID, "inconclusive"]);
const NO_CHANGES = { fixed: [], regressed: [], unchanged: 0, inconclusive: 0 };

export function testResult(input: TestInput): FixTestResult {
  const { test } = input;
  if (!test) {
    return {
      state: "none",
      method: null,
      gates: [],
      changed: NO_CHANGES,
      cases: [],
      coverage: { compared: 0, required: MIN_TEST_CASES },
      nextAction: "The test starts when a sandbox eval covers the prompt.",
      passed: false,
      refusal: null,
    };
  }
  const method = methodOf(test);
  const base = { method, coverage: { compared: 0, required: MIN_TEST_CASES }, passed: false };
  if (test.status === "refused") {
    const refusal = test.refusal ?? { code: "refused", message: "The test was refused." };
    return {
      ...base,
      state: "refused",
      gates: [],
      changed: NO_CHANGES,
      cases: [],
      nextAction: `${refusal.message} Fix this, then start the test again.`,
      refusal,
    };
  }
  const done =
    input.comparison !== null &&
    input.baseline?.state === "completed" &&
    input.candidate?.state === "completed";
  if (!done) {
    return {
      ...base,
      state: "running",
      gates: [],
      changed: NO_CHANGES,
      cases: [],
      nextAction: "The baseline and the candidate run on the same cases. Wait for both to end.",
      refusal: null,
    };
  }
  const comparison = input.comparison as Comparison | CompareRefusal;
  const compared = comparison.ok ? comparison.cases : [];
  const valid = compared.filter((one) => VALID.has(one.change));
  const regressed = compared.filter(isRegression).map(refOf);
  const fixed = compared.filter((one) => one.change === "improved").map(refOf);
  const gates: Gate[] = [
    versionGate(test, input.baseline as SideRuns, input.candidate as SideRuns),
    {
      code: "inputs",
      ok: test.testKey === input.currentKey,
      text:
        test.testKey === input.currentKey
          ? "The test is of the fix and the eval as they are now."
          : "The fix or its eval changed after the test. The results are out of date.",
    },
    coverageGate(valid.length, comparison),
    {
      code: "regressions",
      ok: regressed.length === 0,
      text:
        regressed.length === 0
          ? "No case regressed."
          : `${regressed.length} ${regressed.length === 1 ? "case" : "cases"} regressed: ${regressed.map((one) => one.name).join(", ")}.`,
    },
    {
      code: "gain",
      ok: fixed.length > 0,
      text:
        fixed.length > 0
          ? `${fixed.length} ${fixed.length === 1 ? "case" : "cases"} went from fail to pass.`
          : "No case went from fail to pass: the change shows no gain on this eval, or the eval does not use the prompt.",
    },
  ];
  const passed = gates.every((gate) => gate.ok);
  return {
    state: "done",
    method,
    gates,
    changed: {
      fixed,
      regressed,
      unchanged: compared.filter((one) => one.change === "unchanged").length,
      inconclusive: compared.filter((one) => one.change === "inconclusive").length,
    },
    cases: compared.filter((one) => SHARED.has(one.change)).map(outcomeOf),
    coverage: { compared: valid.length, required: MIN_TEST_CASES },
    nextAction: passed
      ? "Every gate passes. A reviewer approves or rejects the fix."
      : nextOf(gates.find((gate) => !gate.ok) as Gate),
    passed,
    refusal: null,
  };
}

/** The test key: the fix's versions and the eval it runs on. A change of either starts a new test. */
export function testKeyParts(input: {
  fixId: string;
  versionKey: string;
  evalId: string | null;
  evalVersionId: string | null;
}): string {
  return [input.fixId, input.versionKey, input.evalId ?? "-", input.evalVersionId ?? "-"].join(
    "\n",
  );
}

function methodOf(test: TestRecord): NonNullable<FixTestResult["method"]> {
  const trials = `${test.trials} ${test.trials === 1 ? "trial" : "trials"} per case`;
  return {
    text: `Sandbox eval ${test.evalName ?? "(none)"}: the prompt ${test.promptName} at ${test.baseline.label} (baseline) against ${test.candidate.label} (candidate), on the same cases, ${trials}.`,
    evalId: test.evalId,
    evalName: test.evalName,
    promptName: test.promptName,
    trials: test.trials,
    baseline: test.baseline,
    candidate: test.candidate,
  };
}

function versionGate(test: TestRecord, baseline: SideRuns, candidate: SideRuns): Gate {
  const sides = [
    { name: "baseline", runs: baseline.runs, versionId: test.baseline.versionId },
    { name: "candidate", runs: candidate.runs, versionId: test.candidate.versionId },
  ];
  const problems: string[] = [];
  for (const side of sides) {
    const started = side.runs.filter((run) => run.sandboxRunId !== null);
    const served = (run: SideRuns["runs"][number]) =>
      run.reads
        .filter((read) => read.ok)
        .flatMap((read) => read.prompts)
        .filter((prompt) => prompt.name === test.promptName);
    const fallback = started.filter((run) => served(run).length === 0).length;
    const other = started.filter(
      (run) =>
        served(run).length > 0 &&
        !served(run).every((prompt) => prompt.pinned && prompt.versionId === side.versionId),
    ).length;
    if (fallback > 0) {
      problems.push(
        `${fallback} of ${started.length} ${side.name} runs did not read the prompt ${test.promptName} from Ratel: they used the code fallback.`,
      );
    }
    if (other > 0) {
      problems.push(
        `${other} of ${started.length} ${side.name} runs read another version of ${test.promptName}.`,
      );
    }
    if (started.length === 0) problems.push(`No ${side.name} run started.`);
  }
  return problems.length === 0
    ? {
        code: "versions",
        ok: true,
        text: `Every run read ${test.promptName} from Ratel: ${test.baseline.label} on the baseline, ${test.candidate.label} on the candidate.`,
      }
    : { code: "versions", ok: false, text: problems.join(" ") };
}

function coverageGate(compared: number, comparison: Comparison | CompareRefusal): Gate {
  if (!comparison.ok) return { code: "coverage", ok: false, text: comparison.message };
  return compared >= MIN_TEST_CASES
    ? { code: "coverage", ok: true, text: `${compared} cases were compared on both runs.` }
    : {
        code: "coverage",
        ok: false,
        text: `Only ${compared} of ${MIN_TEST_CASES} required cases were compared on both runs.`,
      };
}

function nextOf(gate: Gate): string {
  switch (gate.code) {
    case "versions":
      return "Make the agent read its prompt with the Ratel SDK (prompts.get) so the runs use the pinned versions, then test the fix again.";
    case "inputs":
      return "A new test starts on the fix as it is now.";
    case "coverage":
      return `Add rows to the eval so that at least ${MIN_TEST_CASES} cases give a valid result, then test the fix again.`;
    case "regressions":
      return "Revise the change so that the regressed cases pass again.";
    case "gain":
      return "Revise the change, or test it on an eval whose failing cases use this prompt.";
  }
}

/** Pass to fail, or a pass on the baseline that has no valid trial on the candidate. */
function isRegression(one: ComparedCase): boolean {
  if (one.change === "regressed") return true;
  return (
    one.change === "inconclusive" &&
    one.baseline?.status === "pass" &&
    one.candidate?.status === "invalid"
  );
}

function outcomeOf(one: ComparedCase): CaseOutcome {
  const change = isRegression(one)
    ? "regressed"
    : one.change === "improved"
      ? "fixed"
      : (one.change as "unchanged" | "inconclusive");
  return {
    ...refOf(one),
    change,
    before: one.baseline?.status ?? null,
    after: one.candidate?.status ?? null,
  };
}

function refOf(one: ComparedCase): CaseRef {
  return { caseId: one.caseId, name: one.name };
}
