import assert from "node:assert/strict";
import { test } from "node:test";
import { issueEvidence } from "@/lib/readings/trace-problems/evidence";
import { fingerprintError } from "@/lib/readings/trace-problems/fingerprint";
import { PROBLEM_KINDS, type Problem } from "@/lib/readings/trace-problems/types";
import { investigatePrompt } from "./investigate-prompt";

const problem = (kind: Problem["kind"], over: Partial<Problem> = {}): Problem =>
  ({
    id: kind,
    kind,
    subjectKey: "update_doc",
    severity: "medium",
    toolIds: ["update_doc"],
    sessions: 12,
    calls: 30,
    occurrences: 30,
    toolMs: 1_000,
    tokens: 0,
    firstSeenAt: 0,
    lastSeenAt: 1,
    error:
      kind === "error_group"
        ? fingerprintError("Description must be 10000 characters or less")
        : null,
    metrics: {
      segment: "codex",
      segmentFailures: 30,
      segmentCalls: 100,
      rate: 0.3,
      otherRate: 0,
      otherCalls: 90,
      otherSegments: "claude",
      toolCalls: 400,
      toolFailures: 30,
      toolSessions: 60,
      failed: 4,
      requested: "edit_doc",
    },
    examples: [{ sessionId: "ses-1", at: 1, calls: 2, eventIds: [] }],
    ...over,
  }) as Problem;

test("the copied issue carries its evidence and asks for the cause; it states no change of its own", () => {
  for (const kind of PROBLEM_KINDS) {
    const one = problem(kind);
    const evidence = issueEvidence(one);
    const text = investigatePrompt({ ...one, ...(evidence ? { evidence } : {}) });
    assert.match(text, /^Investigate an issue Ratel found/, kind);
    assert.match(text, /update_doc/, kind);
    assert.match(text, /- ses-1/, kind);
    assert.match(text, /Ratel has not seen the code/, kind);
    assert.match(text, /If it is, say so and change nothing\./, kind);
    assert.match(text, /Never make a tool skip a check/, kind);
    if (evidence)
      assert.ok(text.includes(evidence.cause) && text.includes(evidence.target.measure), kind);
    else assert.doesNotMatch(text, /Number to watch/, kind);
    assert.doesNotMatch(text, /undefined|NaN|\[object/, kind);
  }
});

test("where it works today is said as a correlation, and left out when there is none", () => {
  const one = problem("segment_outlier");
  const evidence = issueEvidence(one)!;
  assert.match(
    investigatePrompt({ ...one, evidence }, "In claude it fails 0% of 90 calls."),
    /In claude it fails 0% of 90 calls\. This is a correlation, not proof of the cause\./,
  );
  assert.doesNotMatch(investigatePrompt({ ...one, evidence }), /correlation/);
});
