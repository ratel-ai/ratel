import { evalRun, trialDetail } from "../../harness/evals-data";
import { okResult, type ViewFixtures } from "../../shell/types";

const projectId = "6f1c2a40-8b7e-4c1d-9a51-3e2b7d0c9f11";
const trial = { evals_get_trial: okResult(trialDetail(64, 3)) };
const hint = {
  hint: "The eval run is completed. Call evals_compare with this runId to compare it with the baseline.",
};
const one = evalRun(81);
const matrix = evalRun(87, {
  cases: 14,
  variants: [
    { model: "claude-haiku-5-5" },
    { model: "claude-sonnet-5-5" },
    { model: "claude-opus-5-5" },
  ],
  scorers: ["Answers the ask", "Calls lookup_order", "Under 5 s"],
});
const running = evalRun(83, { running: true, cases: 8 });

/** `evals_get_run`, its dense, empty, running, redacted and baseline runs. */
const fixtures: ViewFixtures = {
  evals_get_run: {
    tool: "evals_get_run",
    input: { projectId, runId: one.runId },
    result: okResult(one, hint),
    calls: trial,
  },
  "evals_get_run · dense": {
    tool: "evals_get_run",
    input: { projectId, runId: matrix.runId },
    result: okResult(matrix, { ...hint, truncated: true }),
    calls: trial,
  },
  "evals_get_run · empty": {
    tool: "evals_get_run",
    input: { projectId },
    result: okResult(evalRun(89, { cases: 0, baseline: null }), hint),
  },
  "evals_get_run · running": {
    tool: "evals_get_run",
    input: { projectId, runId: running.runId },
    result: okResult(running, {
      hint: "The eval run is still running after a wait of 20 seconds. Call evals_get_run again.",
    }),
    calls: { ...trial, evals_get_run: okResult({ ...evalRun(83, { cases: 8 }) }, hint) },
  },
  "evals_get_run · redacted": {
    tool: "evals_get_run",
    input: { projectId },
    result: okResult(evalRun(85, { withheld: true }), hint),
    calls: trial,
  },
  "evals_get_run · baseline": {
    tool: "evals_get_run",
    input: { projectId },
    result: okResult(evalRun(91, { baseline: "self", trialsPerCase: 3 }), hint),
    calls: trial,
  },
};

export default fixtures;
