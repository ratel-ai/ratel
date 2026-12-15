import assert from "node:assert/strict";
import { test } from "node:test";
import { computeSeams } from "@/lib/readings/trace-signals/signals/compute-job";
import { computeSeamFills, fillComputeSeams, sessionIssuesRegistration } from "./register";

test("the registration adds no job and fills the signal run's store seam", () => {
  assert.deepEqual(sessionIssuesRegistration, {});
  const seams: typeof computeSeams = {};
  fillComputeSeams(seams);
  assert.equal(seams.storeSessionIssues, computeSeamFills.storeSessionIssues);
  // Loading the module filled the run's own seams.
  assert.equal(computeSeams.storeSessionIssues, computeSeamFills.storeSessionIssues);
});
