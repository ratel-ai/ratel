import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprintError } from "@/lib/readings/trace-problems/fingerprint";
import { errorHint } from "@/lib/readings/trace-problems/hints";
import { PROBLEM_KINDS, type ProblemKind } from "@/lib/readings/trace-problems/types";
import { type SessionIssueInput, sessionIssueFixKind } from "./session-issues";
import {
  isSmallChange,
  limitWords,
  MAX_SUGGESTION_STEPS,
  type SuggestionContext,
  sessionFixPrompt,
  sessionSuggestion,
} from "./session-suggestions";

/**
 * What to change for a session issue, written by rules: every issue that maps
 * to a fix gets the four parts; a specific (an argument, a limit, a tool, an
 * account) is said only when the error's own words gave it; the text keeps to
 * the product's words.
 */

/** Words the product never shows (DESIGN.md, The product's nouns). */
const FORBIDDEN = /workflow|tool craft|suggestion|proposal|signal|craft|jev|bm25|—/i;
const CTX: SuggestionContext = { name: (id) => id };

let seq = 0;
function issue(
  kind: ProblemKind,
  tool: string,
  over: Partial<SessionIssueInput> = {},
): SessionIssueInput {
  seq += 1;
  return {
    id: `si-${seq}`,
    kind,
    subjectKey: tool,
    toolIds: tool ? [tool] : [],
    severity: "medium",
    occurrences: 6,
    calls: 24,
    sessions: 12,
    toolMs: 95_000,
    argsBytes: 0,
    costUsd: null,
    metrics: {},
    windowDays: 30,
    firstSeenAt: 0,
    lastSeenAt: 0,
    ...over,
  };
}

/** An error issue as the reading builds it from a message: its fingerprint and what the rules read in it. */
function errorIssue(
  tool: string,
  message: string,
  over: Partial<SessionIssueInput> = {},
): SessionIssueInput {
  const hint = errorHint(message);
  return issue("error_group", tool, {
    subjectKey: `${tool}|k`,
    error: fingerprintError(message),
    ...(hint ? { hint } : {}),
    metrics: { recovered: 2, failedAgain: 9, movedOn: 3, endedSession: 1, fastRejected: 20 },
    ...over,
  });
}

function suggest(one: SessionIssueInput, ctx: SuggestionContext = CTX) {
  const kind = sessionIssueFixKind(one);
  assert.ok(kind, `${one.kind} maps to a fix`);
  return sessionSuggestion(one, kind, ctx);
}

const EVERY: readonly SessionIssueInput[] = [
  errorIssue("create_task", "validation_failed"),
  errorIssue("create_task", "Invalid statusKey or statusId"),
  errorIssue("update_doc", "Description must be 10000 characters or less"),
  errorIssue("get_order", "Order not found"),
  errorIssue("send_email", "Rate limit exceeded"),
  errorIssue(
    "download_document",
    "It may be a text-only document, use get_document_content to read its text instead.",
  ),
  errorIssue("link_pr", "No valid GitHub token available. Please connect your GitHub account."),
  issue("retry_while_failing", "save_note", {
    error: fingerprintError("validation_failed"),
    metrics: { maxFailures: 4, recovered: 1 },
  }),
  issue("repeated_call", "list_tickets", { metrics: { maxRun: 9, duplicates: 0 } }),
  issue("repeated_call", "get_ticket", { metrics: { maxRun: 6, duplicates: 14 } }),
  issue("call_circle", "read_a", {
    subjectKey: "read_a>read_b",
    toolIds: ["read_a", "read_b"],
    metrics: { repeats: 12, maxRepeats: 4 },
  }),
  issue("slow_call", "export_report", { metrics: { maxMs: 48_000, maxTypicalMs: 900 } }),
  issue("large_arguments", "write_doc", {
    argsBytes: 4_200_000,
    metrics: { maxBytes: 410_000, resent: 7 },
  }),
  issue("large_arguments", "upload_file", {
    argsBytes: 900_000,
    metrics: { maxBytes: 300_000, resent: 0 },
  }),
  issue("search_run", "", { subjectKey: "search", metrics: { endedWithoutCall: 2 } }),
  issue("guessed_tool", "find_customer", {
    subjectKey: "lookup_client>find_customer",
    metrics: { requested: "lookup_client" },
  }),
  issue("ended_on_failure", "close_ticket", { metrics: { noDetail: 3 } }),
  issue("recovery_path", "update_ticket", {
    subjectKey: "update_ticket|find_schema>edit_brief",
    toolIds: ["update_ticket", "find_schema", "edit_brief"],
    metrics: {
      detourCalls: 40,
      afterFailureShare: 0.3,
      afterSuccessShare: 0.01,
      lift: 30,
      toolOkCalls: 700,
    },
  }),
  issue("segment_outlier", "run_command", {
    subjectKey: "run_command|codex",
    metrics: {
      segment: "codex",
      otherSegments: "claude",
      rate: 0.21,
      otherRate: 0.02,
      segmentCalls: 1_400,
    },
  }),
  issue("change_point", "export_report", {
    subjectKey: "export_report|latency",
    metrics: { measure: "latency", since: Date.UTC(2026, 10, 10), before: 900, after: 4_200 },
  }),
];

test("every issue that maps to a fix gets the four parts, in plain words, with its tool named and its number today", () => {
  const kinds = new Set(EVERY.map((one) => one.kind));
  // An outage and a run that ended without an answer have no fix, so they have nothing to say here; a change point has one only when the tool became slower.
  for (const kind of PROBLEM_KINDS)
    assert.ok(
      kinds.has(kind) ||
        kind === "error_burst" ||
        kind === "run_no_answer" ||
        // Their fix comes from the cause, read in a later step.
        kind === "answer_truncated" ||
        kind === "context_growth" ||
        kind === "hidden_error" ||
        kind === "fixed_call" ||
        kind === "chained_calls" ||
        kind === "costlier_model" ||
        kind === "never_works" ||
        kind === "time_limit_cut" ||
        kind === "tool_pending" ||
        kind === "empty_answer",
      `${kind} is covered`,
    );
  assert.equal(
    sessionIssueFixKind(
      issue("run_no_answer", "", { subjectKey: "all", metrics: { limitMs: 45_000 } }),
    ),
    null,
  );
  assert.equal(
    sessionIssueFixKind(
      issue("change_point", "create_task", {
        subjectKey: "create_task|failures",
        metrics: { measure: "failures" },
      }),
    ),
    null,
  );
  for (const one of EVERY) {
    const suggestion = suggest(one);
    const tool = one.toolIds[0];
    assert.ok(suggestion.what.length > 0 && suggestion.what.length <= 140, suggestion.what);
    assert.match(suggestion.what, /^[A-Z].*\.$/, suggestion.what);
    if (tool) assert.ok(suggestion.what.includes(tool), `${suggestion.what} names ${tool}`);
    assert.ok(
      suggestion.steps.length >= 2 && suggestion.steps.length <= MAX_SUGGESTION_STEPS,
      `${one.kind}: ${suggestion.steps.length} steps`,
    );
    for (const step of suggestion.steps) assert.match(step, /^[A-Z].*\.$/, step);
    // The rule holds for any tool: it names none of this issue's.
    assert.ok(suggestion.rule.length > 0);
    for (const id of one.toolIds) assert.ok(!suggestion.rule.includes(id), suggestion.rule);
    // What should drop, with what it is today and over how long.
    assert.match(suggestion.watch, /\d/, suggestion.watch);
    assert.match(suggestion.watch, /over the last 30 days\.$/, suggestion.watch);
    for (const text of [suggestion.what, ...suggestion.steps, suggestion.rule, suggestion.watch])
      assert.doesNotMatch(text, FORBIDDEN, text);
  }
});

test("a specific is said only when the error's own words gave it", () => {
  // The argument and the limit, read from the message.
  const limit = suggest(errorIssue("update_doc", "Description must be 10000 characters or less"));
  assert.equal(
    limit.what,
    "State the 10,000-character limit on Description in update_doc's input schema.",
  );
  assert.equal(limit.steps[0], "Set maxLength: 10000 on Description in the schema.");
  assert.equal(limit.basis, "message");
  // A limit with no number read: the general change, and it says so.
  const vague = suggest(errorIssue("update_doc", "Payload too large"));
  assert.equal(vague.what, "State the limit this error names in update_doc's input schema.");
  assert.equal(vague.basis, "kind");
  assert.doesNotMatch([vague.what, ...vague.steps].join(" "), /\d/);

  const argument = suggest(errorIssue("create_task", "Invalid statusKey or statusId"));
  assert.equal(argument.what, "State the rule for statusKey in create_task's input schema.");
  assert.equal(argument.basis, "message");
  const unnamed = suggest(errorIssue("create_task", "The request could not be validated"));
  assert.equal(unnamed.what, "Put the rule this error states into create_task's input schema.");
  assert.equal(unnamed.basis, "kind");

  const account = suggest(
    errorIssue("link_pr", "No valid GitHub token available. Please connect your GitHub account."),
  );
  assert.equal(
    account.what,
    "Connect GitHub for the people who use this agent: link_pr cannot run without it.",
  );
  assert.equal(account.basis, "message");
  const noName = suggest(errorIssue("link_pr", "Not authenticated"));
  assert.equal(noName.what, "Connect the account link_pr needs.");
  assert.equal(noName.basis, "kind");
});

test("a tool an error names is said only when the catalog has it", () => {
  const one = errorIssue(
    "download_document",
    "It may be a text-only document, use get_document_content to read its text instead.",
  );
  const catalog = new Map([["get_document_content", "Get document content"]]);
  const known = suggest(one, { name: (id) => id, knownTool: (id) => catalog.get(id) ?? null });
  assert.equal(
    known.what,
    "Say in download_document's description when to use Get document content instead.",
  );
  assert.equal(known.basis, "message");
  // The catalog has no such tool (renamed, or another server's): the change is said without a name.
  const unknown = suggest(one, { name: (id) => id, knownTool: () => null });
  assert.equal(unknown.what, "Say in download_document's description which tool to use instead.");
  assert.equal(unknown.basis, "kind");
  assert.ok(
    ![unknown.what, ...unknown.steps].some((text) => text.includes("get_document_content")),
  );
});

test("a bare code says what its timing shows, and counts the failures the agent repeated", () => {
  const bare = suggest(errorIssue("create_task", "validation_failed"));
  assert.equal(
    bare.what,
    "Make create_task say why it failed: today it returns only the code validation_failed.",
  );
  assert.equal(
    bare.steps[1],
    "Start with its argument checks: 20 of 24 failures came back at once, before the tool did any work.",
  );
  assert.equal(
    bare.watch,
    "Failures of create_task the agent repeated without a fix: 9 of 24 over the last 30 days.",
  );
  // Rows stored before the timing was counted say the general step.
  const old = suggest(
    errorIssue("create_task", "validation_failed", { metrics: { recovered: 0 } }),
  );
  assert.equal(old.steps[1], "Add what the agent should send or do instead.");
  assert.equal(
    old.watch,
    "Failed calls of create_task with this code: 24 in 12 sessions over the last 30 days.",
  );
  // No message at all.
  assert.match(suggest(errorIssue("create_task", "")).what, /today it returns no message\.$/);
});

test("the limit's words and the prompt for a coding agent", () => {
  assert.equal(limitWords({ value: 10000, unit: "characters" }), "10,000-character");
  assert.equal(limitWords({ value: 50, unit: "items" }), "50-item");
  const first = suggest(EVERY[0]!);
  const second = suggest(EVERY[7]!);
  const prompt = sessionFixPrompt({
    title: "Make create_task fail clearly",
    claims: ["Failed 24 times in 12 sessions."],
    tools: ["create_task"],
    suggestions: [first, second],
  });
  assert.deepEqual(prompt.split("\n").slice(0, 5), [
    "Ratel found a change that would make this agent better: Make create_task fail clearly.",
    "",
    "## Problem",
    "- Failed 24 times in 12 sessions.",
    "Tools involved: create_task",
  ]);
  for (const part of [
    "## Change",
    first.what,
    `1. ${first.steps[0]}`,
    "## Why",
    first.rule,
    "## How to check",
    `${first.watch} It should drop after the change.`,
    "## Also",
    second.what,
  ]) {
    assert.ok(prompt.includes(part), part);
  }
  // The rule is said once.
  assert.equal(prompt.split("## Why").length, 2);
  assert.doesNotMatch(prompt, FORBIDDEN);
});

test("a window issue's fix says what the traces found about its cause, and says so when they found nothing", () => {
  const recovery = (metrics: Record<string, number | string>) =>
    issue("recovery_path", "mcp__board__update", {
      subjectKey: "mcp__board__update|ToolSearch>mcp__board__edit_brief",
      toolIds: ["mcp__board__update", "ToolSearch", "mcp__board__edit_brief"],
      metrics: {
        detourCalls: 40,
        afterFailureShare: 0.3,
        afterSuccessShare: 0,
        toolOkCalls: 700,
        ...metrics,
      },
    });
  // Doing the step first already works in the project's own sessions: the fix is that order, proven, and the tool never does the step itself.
  const proven = suggest(
    recovery({
      siblings: "mcp__board__edit_brief",
      stepFirstCalls: 635,
      stepFirstRate: 0.011,
      withoutStepCalls: 156,
      withoutStepRate: 0.2885,
    }),
  );
  assert.equal(
    proven.what,
    "Have the agent run mcp__board__edit_brief before the calls of mcp__board__update that need it, as it already does in the sessions where mcp__board__update works.",
  );
  // The step is needed for some calls, not all: it says how many worked without it and asks for the case that needs it.
  assert.match(
    proven.steps[1]!,
    /^Say when, not "always": 111 of 156 calls made without mcp__board__edit_brief worked\. Name the case that needs it/,
  );
  // One small change, and how to take it back.
  assert.deepEqual(
    [proven.size, proven.undo],
    [
      "instruction",
      "Remove the line you added to the tool's description or the agent's instructions.",
    ],
  );
  assert.equal(
    proven.steps[0],
    "When mcp__board__edit_brief had already run in the session, mcp__board__update failed 1% of 635 calls; without it, 29% of 156.",
  );
  // The agent looked the step up each time first: load the two together.
  assert.match(
    proven.steps[2]!,
    /^The agent ran ToolSearch before mcp__board__edit_brief each time/,
  );
  assert.match(proven.proof!, /failed 1% of 635 calls, against 29% of 156 otherwise\.$/);
  assert.equal(proven.basis, "message");
  for (const text of [proven.what, ...proven.steps])
    assert.doesNotMatch(text, /inside|do what/, text);
  // Not proven: something to find out, with no proof.
  const unproven = suggest(
    recovery({
      siblings: "",
      stepFirstCalls: 40,
      stepFirstRate: 0.02,
      withoutStepCalls: 80,
      withoutStepRate: 0.025,
    }),
  );
  assert.match(unproven.what, /^Find what ToolSearch and mcp__board__edit_brief gives the agent/);
  assert.equal(unproven.proof, undefined);
  assert.equal(unproven.basis, "kind");

  const harness = (metrics: Record<string, number | string>) =>
    issue("segment_outlier", "plan_gate", {
      subjectKey: "plan_gate|codex",
      metrics: {
        segment: "codex",
        otherSegments: "claude",
        rate: 0.29,
        otherRate: 0,
        segmentCalls: 65,
        ...metrics,
      },
    });
  const rejected = suggest(harness({ fastRejectShare: 0.9, otherFastRejectShare: 0.1 }));
  assert.equal(
    rejected.what,
    "Add an example call to plan_gate's description and tighten its schema, so codex sends what claude send.",
  );
  assert.match(
    rejected.steps[0]!,
    /^90% of its failures in codex came back before any work, against 10% in claude/,
  );
  const silent = suggest(harness({ fastRejectShare: 0, otherFastRejectShare: 0 }));
  assert.equal(
    silent.what,
    "Find why plan_gate fails in codex and not in claude: its failures there carry no reason.",
  );
  // What to send asks for a class, never the message.
  assert.ok(
    silent.steps.some(
      (step) =>
        step.startsWith("Send a class with each failed call") &&
        step.includes("The message itself is not needed"),
    ),
  );
  // Turned down at once, and the next call worked, in that harness: the corrected arguments are the fix.
  const corrected = suggest(
    harness({ fastRejectShare: 0.63, segmentFailures: 19, nextWorked: 14 }),
  );
  assert.equal(
    corrected.what,
    "Make plan_gate's first call right in codex: its failed calls are turned down at once, and the corrected call works.",
  );
  assert.match(
    corrected.proof!,
    /^In codex, 63% of plan_gate's failures were turned down at once, and its next call worked 14 of 19 times/,
  );
  // Where one value is valid, the parameter is made optional or derived before any rule goes into the schema.
  assert.match(
    corrected.steps[1]!,
    /^If only one value is valid where the call is made, make the parameter optional or derive it/,
  );
  assert.equal(corrected.size, "schema");

  // A rise in failures turned down before any work is a change to what the tool takes: it maps to a schema fix.
  const rise = issue("change_point", "create_task", {
    subjectKey: "create_task|failures",
    metrics: {
      measure: "failures",
      since: Date.UTC(2026, 10, 10),
      before: 0.03,
      after: 0.19,
      fastRejectShare: 0.82,
    },
  });
  assert.equal(sessionIssueFixKind(rise), "schema");
  const told = suggest(rise);
  assert.equal(
    told.what,
    "Find what changed on Nov 10 in create_task's input checks or in what the agent sends: its calls are turned down before any work.",
  );
  assert.match(told.steps[0]!, /^82% of its failures since Nov 10 came back before any work/);
});

test("a fix is one small change that can be taken back, or it is not a fix to make and measure", () => {
  // Small: a schema, an instruction, an error text, a description, a name. Each says how to undo it, and the prompt carries it.
  const limit = suggest(errorIssue("update_doc", "Description must be 10000 characters or less"));
  assert.deepEqual([limit.size, isSmallChange("schema")], ["schema", true]);
  assert.match(limit.undo!, /^Remove the constraint/);
  assert.ok(
    sessionFixPrompt({
      title: "t",
      claims: ["c"],
      tools: ["update_doc"],
      suggestions: [limit],
    }).includes("## To undo\n" + limit.undo),
  );
  // Not small: a batch call, a combined tool, a faster tool, a new tool.
  for (const kind of ["enrich", "combine", "faster", "build"] as const)
    assert.equal(isSmallChange(kind), false, kind);
  const slow = suggest(
    issue("slow_call", "export_report", { metrics: { maxMs: 48_000, maxTypicalMs: 900 } }),
  );
  assert.deepEqual([slow.size, slow.undo], [undefined, undefined]);
});
