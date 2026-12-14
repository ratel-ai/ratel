import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeProblems } from "./analyze";
import { type TelemetryCapabilities, telemetryCapabilities, telemetryGaps } from "./capabilities";
import { issueVerdict, WITHHELD_REASON_TEXT, WITHHELD_REASONS } from "./evidence";
import { fingerprintError } from "./fingerprint";
import { TEST_T0, testSession } from "./testing";
import { resolveProblemThresholds } from "./thresholds";
import { buildTimelines } from "./timeline";
import type { Problem, ProblemKind } from "./types";

/**
 * An issue is shown only when the traces hold its cause. Two telemetry shapes
 * from the projects this was measured on: one like a coding agent's (failures
 * carry only a code, no argument hashes, one model span per run) and one like
 * an MCP agent's (some failures say why, argument sizes, no model calls).
 */

const HOUR = 3_600_000;
const T = { ...resolveProblemThresholds({}), minIssueSessions: 1 };

const BARE: TelemetryCapabilities = {
  calls: 5_000,
  failures: 400,
  errorTextShare: 0,
  argHashShare: 0,
  argSizeShare: 0,
  modelCalls: 300,
  modelCallsPerCall: 0.06,
};
const SOME_TEXT: TelemetryCapabilities = {
  calls: 5_000,
  failures: 300,
  errorTextShare: 0.28,
  argHashShare: 0,
  argSizeShare: 1,
  modelCalls: 0,
  modelCallsPerCall: 0,
};
const FULL: TelemetryCapabilities = {
  calls: 5_000,
  failures: 300,
  errorTextShare: 0.9,
  argHashShare: 1,
  argSizeShare: 1,
  modelCalls: 5_200,
  modelCallsPerCall: 1.04,
};

const problem = (kind: ProblemKind, over: Partial<Problem> = {}): Problem => ({
  id: `${kind}:x`,
  kind,
  subjectKey: "x",
  toolIds: ["x"],
  severity: "medium",
  occurrences: 10,
  calls: 30,
  sessions: 8,
  toolMs: 1_000,
  argsBytes: 0,
  costUsd: null,
  tokens: 0,
  firstSeenAt: 0,
  lastSeenAt: 0,
  examples: [],
  ...over,
  // The tool's own figures, as the analysis sets them on what it judges: its control and its target.
  metrics: {
    toolCalls: 400,
    toolFailures: 40,
    toolFailedSessions: 30,
    otherToolsRate: 0.02,
    ...over.metrics,
  },
});

test("the telemetry profile reads what a project sends, and names what is missing with what to send", () => {
  const bare = Array.from({ length: 30 }, (_, i) =>
    testSession(`b-${i}`, TEST_T0 + i * HOUR)
      .call("Bash", { error: "tool_error", hash: undefined, bytes: null })
      .call("Bash", { bytes: null })
      .model(1000, 50),
  );
  const c = telemetryCapabilities(buildTimelines(bare.flatMap((session) => session.rows)));
  assert.deepEqual([c.failures, c.errorTextShare, c.argHashShare, c.argSizeShare], [30, 0, 0, 0]);
  // One model span per session of three calls: well under one per step.
  assert.ok(c.modelCallsPerCall! < 0.6);
  // No call names its harness or agent: segments can't be compared.
  assert.deepEqual(
    telemetryGaps({ ...c, calls: 200, modelCallsPerCall: 0.06 }).map((gap) => gap.key),
    ["error_text", "argument_hashes", "model_calls_per_step", "segments"],
  );
  assert.deepEqual(
    telemetryGaps({ ...FULL, segmentShare: 1, catalogKnown: false }).map((gap) => gap.key),
    ["tool_catalog"],
  );
  assert.deepEqual(
    telemetryGaps(SOME_TEXT).map((gap) => gap.key),
    ["argument_hashes", "model_calls"],
  );
  assert.deepEqual(telemetryGaps(FULL), []);
  for (const gap of telemetryGaps(BARE)) assert.ok(gap.missing && gap.hides && gap.send, gap.key);
  // Hashes count only when calls carry them.
  const hashed = testSession("h").call("read", { hash: "a" }).call("read", { hash: "b" });
  assert.equal(telemetryCapabilities(buildTimelines(hashed.rows)).argHashShare, 1);
});

test("a failure is shown when its message names the cause, or when it gives no reason while the project's other tools do", () => {
  const named = problem("error_group", {
    error: fingerprintError("Description must be 10000 characters or less"),
  });
  const verdict = issueVerdict(named, BARE);
  assert.ok(verdict.shown);
  assert.equal(verdict.cause, "The message names what was wrong.");
  const bare = problem("error_group", { error: fingerprintError("validation_failed") });
  // The project sends reasons elsewhere: this tool doesn't, and that is the issue.
  assert.equal(issueVerdict(bare, SOME_TEXT).shown, true);
  // The project sends no reasons at all: the code is the telemetry's, not the tool's.
  assert.deepEqual(issueVerdict(bare, BARE), {
    shown: false,
    reason: "no_error_text",
    needs: "error_text",
  });
  // A message no rule can read, unless a decision model named the fix.
  const unclear = problem("error_group", {
    error: fingerprintError("Only Acme-authored documents can be updated"),
  });
  assert.deepEqual(issueVerdict(unclear, FULL), {
    shown: false,
    reason: "unknown_cause",
    needs: null,
  });
  assert.equal(
    issueVerdict({ ...unclear, hint: { decided: { fix: "tell-apart", probability: 0.9 } } }, FULL)
      .shown,
    true,
  );
  // Retries and sessions that ended follow the failure they are about.
  assert.equal(
    issueVerdict(
      problem("retry_while_failing", { error: fingerprintError("validation_failed") }),
      BARE,
    ).shown,
    false,
  );
  assert.equal(issueVerdict(problem("ended_on_failure"), SOME_TEXT).shown, true);
  assert.equal(issueVerdict(problem("ended_on_failure"), BARE).shown, false);
});

test("a level is never an issue: slow calls, repeats with different arguments and patterns without a cause are withheld", () => {
  assert.deepEqual(
    issueVerdict(problem("slow_call", { metrics: { maxMs: 2_782_926, maxTypicalMs: 769 } }), FULL),
    { shown: false, reason: "no_baseline_change", needs: null },
  );
  // Repeats: only the very same arguments are waste; without hashes it can't be told.
  assert.deepEqual(
    issueVerdict(problem("repeated_call", { metrics: { duplicates: 0, sameSize: 40 } }), BARE),
    { shown: false, reason: "no_argument_hashes", needs: "argument_hashes" },
  );
  assert.deepEqual(issueVerdict(problem("repeated_call", { metrics: { duplicates: 0 } }), FULL), {
    shown: false,
    reason: "different_arguments",
    needs: null,
  });
  assert.equal(
    issueVerdict(problem("repeated_call", { metrics: { duplicates: 12 } }), FULL).shown,
    true,
  );
  assert.equal(issueVerdict(problem("call_circle"), FULL).shown, false);
  assert.equal(issueVerdict(problem("search_run"), FULL).shown, false);
  // A name the agent does not have is a problem only when the call failed: otherwise it already resolves.
  assert.equal(
    issueVerdict(
      problem("guessed_tool", { metrics: { requested: "lookup_client", failed: 6 } }),
      BARE,
    ).shown,
    true,
  );
  assert.deepEqual(
    issueVerdict(
      problem("guessed_tool", { metrics: { requested: "lookup_client", failed: 0 } }),
      BARE,
    ),
    { shown: false, reason: "name_resolves", needs: null },
  );
  assert.equal(
    issueVerdict(problem("large_arguments", { metrics: { resent: 7 } }), BARE).shown,
    true,
  );
  assert.equal(
    issueVerdict(problem("large_arguments", { metrics: { resent: 0 } }), BARE).shown,
    false,
  );
});

test("several sessions failing at once is an outage only when the message says the service failed", () => {
  assert.equal(
    issueVerdict(problem("error_burst", { error: fingerprintError("Internal server error") }), FULL)
      .shown,
    true,
  );
  assert.deepEqual(
    issueVerdict(problem("error_burst", { error: fingerprintError("tool_error") }), BARE),
    { shown: false, reason: "not_a_service_failure", needs: "error_text" },
  );
  assert.deepEqual(
    issueVerdict(problem("error_burst", { error: fingerprintError("Task not found") }), FULL),
    { shown: false, reason: "not_a_service_failure", needs: null },
  );
  for (const reason of WITHHELD_REASONS) assert.ok(WITHHELD_REASON_TEXT[reason].length > 0, reason);
});

test("the analysis lists only issues with evidence when asked, and counts the rest by reason; otherwise it is as before", () => {
  // A coding agent: a broad tool repeated and slow, failing with a bare code, in sessions that send no reasons.
  const sessions = Array.from({ length: 24 }, (_, i) =>
    testSession(`s-${i}`, TEST_T0 + i * HOUR)
      .calls(6, "Bash", { bytes: null })
      .call("Bash", { error: "tool_error", bytes: null })
      .call("Bash", { ms: 600_000, bytes: null }),
  );
  const rows = sessions.flatMap((session) => session.rows);
  const before = analyzeProblems(rows, { thresholds: T, windowMs: 24 * HOUR });
  const gated = analyzeProblems(rows, {
    thresholds: T,
    windowMs: 24 * HOUR,
    requireEvidence: true,
  });
  assert.ok(before.problems.length >= 2);
  assert.equal(before.withheld, undefined);
  assert.deepEqual(gated.problems, []);
  assert.equal(
    gated.withheld!.reduce((total, entry) => total + entry.issues, 0),
    before.problems.length,
  );
  assert.ok(gated.withheld!.some((entry) => entry.reason === "no_error_text"));
  assert.ok(gated.gaps!.some((gap) => gap.key === "error_text"));
  // Totals and sessions do not depend on what is shown.
  assert.deepEqual(gated.totals.calls, before.totals.calls);
});
