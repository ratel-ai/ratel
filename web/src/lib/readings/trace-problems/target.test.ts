import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprintError } from "./fingerprint";
import { measureTarget, parseTargetSpec } from "./target";
import { TEST_T0, testSession } from "./testing";
import { buildTimelines } from "./timeline";

/** A fix's number is read again from the timelines alone: the issue does not have to be found a second time. */

const HOUR = 3_600_000;

test("each target is read from the calls it is about, with how many calls it stands on", () => {
  const claude = testSession("a", TEST_T0, "claude")
    .call("gate")
    .call("gate")
    .call("gate", { error: "Milestone not found" })
    .call("gate", { ms: 900 });
  const codex = testSession("b", TEST_T0 + HOUR, "codex")
    .call("gate", { error: "Milestone not found" })
    .call("gate", { error: "Internal server error" })
    .call("other");
  const timelines = buildTimelines([...claude.rows, ...codex.rows]);
  assert.deepEqual(measureTarget({ read: "failure_share", toolId: "gate" }, timelines), {
    value: 0.5,
    base: 6,
  });
  assert.deepEqual(
    measureTarget({ read: "segment_failure_share", toolId: "gate", segment: "codex" }, timelines),
    { value: 1, base: 2 },
  );
  assert.deepEqual(
    measureTarget(
      {
        read: "message_share",
        toolId: "gate",
        errorKey: fingerprintError("Milestone not found").key,
      },
      timelines,
    ),
    { value: 2 / 6, base: 6 },
  );
  assert.deepEqual(measureTarget({ read: "waited_median", toolId: "gate" }, timelines), {
    value: 100,
    base: 6,
  });
  // No such call since: nothing to say yet.
  assert.equal(measureTarget({ read: "failure_share", toolId: "missing" }, timelines), null);
});

test("failures without a step first leave out the calls made after the step, and the retries of a failure", () => {
  // update fails, the agent edits the brief, update works: one call without the step (failed), one with it.
  const detour = testSession("d")
    .call("update", { error: "tool_error" })
    .call("edit_brief")
    .call("update");
  // update works twice with no step: two more calls without it. A failure retried at once counts once.
  const plain = testSession("p", TEST_T0 + HOUR)
    .call("update")
    .call("update")
    .call("update", { error: "tool_error" })
    .call("update", { error: "tool_error" });
  const spec = {
    read: "without_step_failure_share" as const,
    toolId: "update",
    steps: ["edit_brief"],
  };
  assert.deepEqual(measureTarget(spec, buildTimelines([...detour.rows, ...plain.rows])), {
    value: 2 / 4,
    base: 4,
  });
  assert.deepEqual(parseTargetSpec(JSON.parse(JSON.stringify(spec))), spec);
  assert.equal(
    parseTargetSpec({ read: "without_step_failure_share", toolId: "update", steps: [] }),
    null,
  );
  assert.equal(parseTargetSpec({ read: "something_else", toolId: "update" }), null);
});
