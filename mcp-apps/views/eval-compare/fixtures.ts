import { evalComparison } from "../../harness/evals-data";
import { okResult, type ViewFixtures } from "../../shell/types";

const projectId = "6f1c2a40-8b7e-4c1d-9a51-3e2b7d0c9f11";
const regressed = {
  hint: "A case went from pass to fail. Read the changed cases, then evals_get_trial for the full output.",
};
const fine = { hint: "Call evals_pin_baseline with this runId to make it the new baseline." };

/** `evals_compare`, its dense, empty (nothing changed), redacted and unpinned comparisons. */
const fixtures: ViewFixtures = {
  evals_compare: {
    tool: "evals_compare",
    input: { projectId },
    result: okResult(evalComparison(98, { cases: 10 }), regressed),
  },
  "evals_compare · dense": {
    tool: "evals_compare",
    input: { projectId },
    result: okResult(evalComparison(95, { cases: 40 }), regressed),
  },
  "evals_compare · empty": {
    tool: "evals_compare",
    input: { projectId },
    result: okResult(evalComparison(97, { cases: 6, quiet: true }), fine),
  },
  "evals_compare · redacted": {
    tool: "evals_compare",
    input: { projectId },
    result: okResult(evalComparison(98, { cases: 10, withheld: true }), regressed),
  },
  "evals_compare · against a run": {
    tool: "evals_compare",
    input: { projectId },
    result: okResult(evalComparison(99, { cases: 8, pinned: false }), fine),
  },
};

export default fixtures;
