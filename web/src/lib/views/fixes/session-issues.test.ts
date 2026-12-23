import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AppRouterContext,
  type AppRouterInstance,
} from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FixDetail } from "@/components/console/fixes/FixDetail";
import { problemAdvice, problemSummary } from "@/lib/readings/trace-problems/copy";
import { fingerprintError } from "@/lib/readings/trace-problems/fingerprint";
import { errorHint } from "@/lib/readings/trace-problems/hints";
import {
  type ErrorClass,
  type ErrorFingerprint,
  PROBLEM_KINDS,
  type ProblemKind,
} from "@/lib/readings/trace-problems/types";
import { CRAFT_KINDS } from "@/lib/synthesis/tool-crafter/types";
import { buildFixes } from "./build";
import type { CatalogTool } from "./code-free";
import { craftOffered } from "./craft-proof";
import { fixGroup } from "./groups";
import { FIX_KIND_LABELS, type FixKind } from "./kinds";
import { findFix } from "./select";
import {
  lastSeenNote,
  type SessionIssueInput,
  sessionExamplesDays,
  sessionFixFigures,
  sessionFixTitles,
  sessionIssueFixKind,
  sessionIssueLink,
  sessionIssueProblem,
} from "./session-issues";
import { sessionSuggestion } from "./session-suggestions";
import { CRAFTS, fixesInput } from "./test-fixtures";

/**
 * Session issues as fixes (RC-398): every kind of issue that names a change
 * builds a fix with its tool as a pin, what to change in the issue's own
 * words, its numbers and a link back to the issue; a kind that only says
 * where to look builds none; and the other sources' fixes are untouched.
 */

/** Words the product never shows (DESIGN.md, The product's nouns). */
const FORBIDDEN = /workflow|tool craft|suggestion|proposal|signal|craft|jev|bm25|—/i;
const DAY = 86_400_000;
const AT = Date.UTC(2026, 9, 20, 12);

const error = (message: string | null): ErrorFingerprint => fingerprintError(message);
const errorOf = (errorClass: ErrorClass, noDetail = false): ErrorFingerprint => ({
  key: `k-${errorClass}`,
  template: noDetail ? "validation_failed" : `${errorClass} message`,
  errorClass,
  noDetail,
});

let seq = 0;
function issue(
  kind: ProblemKind,
  tool: string,
  over: Partial<SessionIssueInput> = {},
): SessionIssueInput {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    kind,
    subjectKey: tool,
    toolIds: [tool],
    severity: "medium",
    occurrences: 6,
    calls: 24,
    sessions: 12,
    toolMs: 95_000,
    argsBytes: 0,
    costUsd: 1.5,
    metrics: {},
    windowDays: 30,
    firstSeenAt: AT - 9 * DAY,
    lastSeenAt: AT - DAY,
    ...over,
  };
}

/** One issue of every kind that names a change, each on a tool of its own. */
const RETRY = issue("retry_while_failing", "save_note", {
  error: error("validation_failed"),
  metrics: { failures: 20, maxFailures: 4, recovered: 2 },
  severity: "high",
});
const REPEAT = issue("repeated_call", "list_tickets", {
  metrics: { maxRun: 9, duplicates: 0, sameSize: 3 },
});
const REPEAT_SAME = issue("repeated_call", "get_ticket", {
  metrics: { maxRun: 6, duplicates: 14, sameSize: 0 },
});
const SLOW = issue("slow_call", "export_report", {
  metrics: { maxMs: 48_000, maxTypicalMs: 900, overLimit: 3, overTypical: 5 },
  costUsd: null,
});
const LARGE = issue("large_arguments", "write_doc", {
  argsBytes: 4_200_000,
  metrics: { maxBytes: 410_000, resent: 7 },
});
const GUESSED = issue("guessed_tool", "find_customer", {
  subjectKey: "lookup_client>find_customer",
  metrics: { requested: "lookup_client", failed: 2 },
  severity: "low",
});
const REJECTED = issue("error_group", "create_task", {
  subjectKey: "create_task|k-validation",
  error: errorOf("validation"),
  metrics: { recovered: 4, endedSession: 1, bursts: 0 },
});
const OVER_LIMIT = issue("error_group", "bulk_update", {
  subjectKey: "bulk_update|k-limit",
  error: errorOf("limit"),
  metrics: { recovered: 1, endedSession: 0, bursts: 0 },
});
const MISSING = issue("error_group", "get_order", {
  subjectKey: "get_order|k-not_found",
  error: errorOf("not_found"),
  metrics: { recovered: 9, endedSession: 0, bursts: 0 },
});
const THROTTLED = issue("error_group", "send_email", {
  subjectKey: "send_email|k-rate_limit",
  error: errorOf("rate_limit"),
  metrics: { recovered: 3, endedSession: 2, bursts: 1 },
});
const BARE = issue("error_group", "issue_refund", {
  subjectKey: "issue_refund|k-other",
  error: errorOf("other", true),
  metrics: { recovered: 0, endedSession: 5, bursts: 0 },
});

const REDIRECTED = issue("error_group", "download_document", {
  subjectKey: "download_document|k-wrong_tool",
  error: errorOf("wrong_tool"),
  metrics: { recovered: 2, endedSession: 0, bursts: 0 },
});
const GAVE_UP = issue("ended_on_failure", "close_ticket", { metrics: { noDetail: 3 } });
const CIRCLE = issue("call_circle", "read_a", {
  subjectKey: "read_a>read_b",
  toolIds: ["read_a", "read_b"],
  metrics: { repeats: 12, maxRepeats: 4, errors: 0 },
});
const SEARCHES = issue("search_run", "", {
  subjectKey: "search",
  toolIds: [],
  metrics: { maxSearches: 5, endedWithoutCall: 2 },
});
const NO_ACCOUNT = issue("error_group", "link_pr", {
  subjectKey: "link_pr|k-not_connected",
  error: errorOf("not_connected"),
  hint: { account: "GitHub" },
});
const DETOUR = issue("recovery_path", "update_ticket", {
  subjectKey: "update_ticket|find_schema>edit_brief",
  toolIds: ["update_ticket", "find_schema", "edit_brief"],
  metrics: {
    detourCalls: 40,
    afterFailureShare: 0.3,
    afterSuccessShare: 0.01,
    lift: 30,
    toolOkCalls: 700,
  },
});
const ONE_HARNESS = issue("segment_outlier", "run_command", {
  subjectKey: "run_command|codex",
  metrics: {
    segment: "codex",
    otherSegments: "claude",
    rate: 0.21,
    otherRate: 0.02,
    segmentCalls: 1_400,
    segmentFailures: 294,
  },
});
const SLOWER = issue("change_point", "render_pdf", {
  subjectKey: "render_pdf|latency",
  metrics: { measure: "latency", since: AT - 5 * DAY, before: 900, after: 4_200 },
});
const FAILING_SINCE = issue("change_point", "sync_crm", {
  subjectKey: "sync_crm|failures",
  metrics: { measure: "failures", since: AT - 5 * DAY, before: 0.02, after: 0.19 },
});
const NO_ACCOUNT_UNNAMED = issue("error_group", "sync_calendar", {
  subjectKey: "sync_calendar|k-not_connected",
  error: errorOf("not_connected"),
});

const WITH_A_CHANGE: readonly [SessionIssueInput, FixKind, string, string][] = [
  [RETRY, "fail-clearly", "Make save_note fail clearly", "Make it fail clearly"],
  [REPEAT, "enrich", "Let one call to list_tickets cover the run", "Cover the run in one call"],
  [
    REPEAT_SAME,
    "enrich",
    "Let get_ticket say when the agent already has the answer",
    "Say when the answer is already there",
  ],
  [SLOW, "faster", "Make export_report faster", "Make it faster"],
  [
    LARGE,
    "schema",
    "Let write_doc take a reference instead of the content",
    "Take a reference instead of the content",
  ],
  [
    GUESSED,
    "rename",
    "Add lookup_client as a name for find_customer",
    "Add the name the agent asks for",
  ],
  [REJECTED, "schema", "Tighten create_task's input schema", "Tighten its input schema"],
  [OVER_LIMIT, "schema", "State bulk_update's limit where the agent reads it", "State its limit"],
  [
    MISSING,
    "prerequisite",
    "Have the agent look the id up before get_order",
    "Look the id up first",
  ],
  [THROTTLED, "enrich", "Offer a batch version of send_email", "Offer a batch version"],
  [BARE, "fail-clearly", "Make issue_refund fail clearly", "Make it fail clearly"],
  [
    REDIRECTED,
    "tell-apart",
    "Say in download_document's description which tool to use instead",
    "Say which tool to use instead",
  ],
  [GAVE_UP, "fail-clearly", "Make close_ticket fail clearly", "Make it fail clearly"],
  // A circle is one job done in rounds; a run of searches is a tool the agent cannot find; a missing login is an account to connect.
  [CIRCLE, "combine", "Combine read_a and read_b into one tool", "Combine 2 steps into one tool"],
  [
    SEARCHES,
    "build",
    "Give the agent a tool for what it keeps searching for",
    "Answer the searches that find nothing",
  ],
  [NO_ACCOUNT, "connect", "Connect GitHub for link_pr", "Connect GitHub"],
  [
    NO_ACCOUNT_UNNAMED,
    "connect",
    "Connect the account sync_calendar needs",
    "Connect the account it needs",
  ],
  // A detour is what the call needs first; one harness failing is the schema every harness reads; a slowdown has its time before to come back to.
  [
    DETOUR,
    "prerequisite",
    "Have the agent run find_schema and edit_brief before update_ticket",
    "Run the step first",
  ],
  [
    ONE_HARNESS,
    "schema",
    "Make run_command work in codex as in the others",
    "Make it work in codex",
  ],
  [
    SLOWER,
    "faster",
    "Bring render_pdf back to its time before the change",
    "Back to its time before the change",
  ],
];

/** Issues that say where to look, not what to change. */
const NO_CHANGE: readonly SessionIssueInput[] = [
  issue("error_burst", "crm_lookup", {
    subjectKey: "crm_lookup|k-server",
    error: errorOf("server"),
    metrics: { maxSessions: 7 },
  }),
  issue("error_group", "crm_lookup", {
    subjectKey: "crm_lookup|k-server",
    error: errorOf("server"),
  }),
  issue("error_group", "crm_lookup", {
    subjectKey: "crm_lookup|k-timeout",
    error: errorOf("timeout"),
  }),
  issue("error_group", "admin_api", {
    subjectKey: "admin_api|k-permission",
    error: errorOf("permission"),
  }),
  issue("error_group", "misc", { subjectKey: "misc|k-other", error: errorOf("other") }),
  FAILING_SINCE,
  // A run that ended without an answer: what stops it is in the customer's setup, so there is nothing to change from the traces.
  issue("run_no_answer", "", {
    subjectKey: "all",
    toolIds: [],
    metrics: {
      limitMs: 45_000,
      atLimit: 40,
      driverCalls: 5,
      driverRate: 0.04,
      otherRate: 0.005,
      runs: 27_488,
    },
  }),
  // An answer cut at the output limit, a context that keeps growing, an error hidden in an ok result: a fix comes from their cause, not yet read.
  issue("answer_truncated", "", {
    subjectKey: "answers",
    toolIds: [],
    metrics: { truncatedCalls: 40, outputLimit: 4_096 },
  }),
  issue("context_growth", "", {
    subjectKey: "runs",
    toolIds: [],
    metrics: { growingRuns: 30, growthTool: "fetch_page" },
  }),
  issue("hidden_error", "save_item", { metrics: { hiddenCalls: 20, hiddenRate: 0.1 } }),
  // A model step that decides nothing: a fix comes from its proof, with proven fixes only (`cause-fixes.ts`).
  issue("fixed_call", "lookup_order", { metrics: { fixedRuns: 120, runs: 400 } }),
  issue("chained_calls", "find_task", {
    subjectKey: "find_task>assign_task",
    toolIds: ["find_task", "assign_task"],
    metrics: { firstCalls: 200, chainedCalls: 196 },
  }),
  // A task on a costlier model: a fix comes from the other model's runs, with proven fixes only.
  issue("costlier_model", "", {
    subjectKey: "task|large-model",
    toolIds: [],
    metrics: { model: "large-model", cheaperModel: "light-model", modelRuns: 240 },
  }),
  // A tool that never works, and runs cut at a time limit (`sessionIssues`): a fix comes from the cause, with proven fixes only.
  issue("never_works", "sync_files", { metrics: { failures: 15, toolCalls: 15 } }),
  issue("time_limit_cut", "", {
    subjectKey: "runs",
    toolIds: [],
    metrics: { cutRuns: 29, limitMs: 7_200_000 },
  }),
  // Runs that end OK with nothing for the person: what stops them is in the agent's loop, which no trace shows.
  issue("tool_pending", "", { subjectKey: "runs", toolIds: [], metrics: { endedRuns: 12 } }),
  issue("empty_answer", "", { subjectKey: "runs", toolIds: [], metrics: { endedRuns: 12 } }),
];

const ALL = [...WITH_A_CHANGE.map(([one]) => one), ...NO_CHANGE];
const model = buildFixes(fixesInput({ sessionIssues: ALL }));
const fixOf = (one: SessionIssueInput) => {
  const fix = findFix(model.open, `session:${one.id}`);
  assert.ok(fix, `no fix for ${one.kind} on ${one.toolIds[0]}`);
  return fix;
};

test("every kind of session issue has a rule: a fix kind, or none on purpose", () => {
  for (const kind of PROBLEM_KINDS) {
    assert.ok(
      ALL.some((one) => one.kind === kind),
      `${kind} is covered here`,
    );
  }
  for (const [one, kind] of WITH_A_CHANGE)
    assert.equal(sessionIssueFixKind(one), kind, `${one.kind} ${one.error?.errorClass ?? ""}`);
  for (const one of NO_CHANGE)
    assert.equal(sessionIssueFixKind(one), null, `${one.kind} ${one.error?.errorClass ?? ""}`);
  // An error with no fingerprint stored names nothing to change.
  assert.equal(sessionIssueFixKind({ kind: "error_group" }), null);
  // The two kinds of change no other source names sit with the other tool changes.
  assert.deepEqual([fixGroup("faster"), fixGroup("rename")], ["tools", "tools"]);
  assert.deepEqual(
    [FIX_KIND_LABELS.faster, FIX_KIND_LABELS.rename],
    ["Make a tool faster", "Rename a tool"],
  );
  // Connecting an account is the one kind only a session issue raises.
  assert.deepEqual([fixGroup("connect"), FIX_KIND_LABELS.connect], ["tools", "Connect an account"]);
});

test("each issue kind with a change to make builds a fix: its tool as a pin, what to change, its numbers and the link to the issue", () => {
  for (const [one, kind, title, short] of WITH_A_CHANGE) {
    const fix = fixOf(one);
    const problem = sessionIssueProblem(one);
    assert.equal(fix.source, "session");
    assert.equal(fix.sourceId, one.id);
    assert.equal(fix.kind, kind, title);
    assert.equal(fix.kindLabel, FIX_KIND_LABELS[kind]);
    // A change in the customer's tool server; telling the agent which tool to use is a change to the descriptions.
    assert.equal(fix.group, kind === "tell-apart" ? "descriptions" : "tools", title);
    assert.equal(fix.group, fixGroup(kind));
    assert.equal(fix.status, "open");
    assert.equal(fix.title, title);
    assert.equal(fix.short, short);
    // The tool as a pin, opening it on Catalog.
    assert.deepEqual(
      fix.subject.tools.map((tool) => tool.id),
      one.toolIds,
    );
    for (const tool of fix.subject.tools) assert.ok(tool.href.startsWith("/project/p1/"));
    // What happened in numbers, and what to change, in the issue's own words.
    assert.equal(fix.why, problemSummary(problem));
    assert.ok(fix.detail.source === "session");
    assert.deepEqual(fix.detail.changes, [problemAdvice(problem)]);
    assert.deepEqual(fix.detail.figures, sessionFixFigures(one));
    // The change as steps, written from the issue (`session-suggestions.ts`).
    const suggestion = sessionSuggestion(one, kind, { name: (id) => id });
    assert.deepEqual(fix.detail.suggestions, [suggestion]);
    // The issue it resolves, opened on its Panel on Session issues, on the window it was read over.
    assert.equal(fix.issues.length, 1);
    assert.equal(fix.issues[0]!.claim, problemSummary(problem));
    assert.deepEqual(fix.issues[0]!.figure, { display: "12", caption: "sessions" });
    assert.equal(
      fix.issues[0]!.href,
      `/project/p1/health/session-issues?days=30&peek=${encodeURIComponent(`${one.kind}:${one.subjectKey}`)}`,
    );
    // Copy prompt for the customer's coding agent; the two decisions the stored issue keeps; nothing Cloud applies itself.
    const prompt = fix.actions.copy?.text ?? "";
    for (const part of [
      title,
      problemSummary(problem),
      suggestion.what,
      ...suggestion.steps,
      suggestion.rule,
      suggestion.watch,
    ])
      assert.ok(prompt.includes(part), part);
    assert.deepEqual(
      [fix.actions.dismiss, fix.actions.markApplied, fix.actions.apply, fix.actions.revert],
      [true, true, false, false],
    );
    // Only a change to the descriptions opens Quality › Descriptions.
    if (kind === "tell-apart") assert.ok(fix.actions.descriptionHref?.includes(one.toolIds[0]!));
    else assert.equal(fix.actions.descriptionHref, null);
    assert.deepEqual(fix.evidence, {
      strength: "solid",
      label: "Solid",
      detail: "Seen in 12 sessions · 24 calls",
    });
    assert.equal(fix.rank.tier, 1, "it resolves an issue");
    assert.equal(fix.rank.count, 12);
    for (const text of [
      fix.title,
      fix.short,
      fix.why,
      ...fix.detail.changes,
      fix.issues[0]!.title,
      fix.actions.copy!.text,
    ])
      assert.doesNotMatch(text, FORBIDDEN, text);
    assert.equal(fix.issues[0]!.problemId, `${one.kind}:${one.subjectKey}`);
  }
  assert.equal(model.open.filter((fix) => fix.source === "session").length, WITH_A_CHANGE.length);
  for (const one of NO_CHANGE)
    assert.equal(findFix(model.open, `session:${one.id}`), null, `${one.kind} builds no fix`);
});

test("its numbers: sessions, calls and tool time, and model cost only when it is known", () => {
  assert.deepEqual(sessionFixFigures(RETRY), [
    { label: "Sessions", value: "12" },
    { label: "Calls", value: "24" },
    { label: "Tool time", value: "1.6 min" },
    { label: "Model cost", value: "$1.50" },
  ]);
  assert.deepEqual(
    sessionFixFigures(SLOW).map((figure) => figure.label),
    ["Sessions", "Calls", "Tool time"],
  );
  assert.deepEqual(
    sessionFixFigures({ sessions: 1_204, calls: 31_000, toolMs: 7_500_000, costUsd: 0.004 }).map(
      (figure) => figure.value,
    ),
    ["1,204", "31,000", "2.1 h", "under $0.01"],
  );
  assert.deepEqual(
    sessionFixFigures({ sessions: 1, calls: 1, toolMs: 420, costUsd: 0 }).map(
      (figure) => figure.value,
    ),
    ["1", "1", "420 ms", "$0.00"],
  );
  // A guessed name with no name stored falls back to the kind's own words.
  assert.deepEqual(
    sessionFixTitles({ kind: "guessed_tool", metrics: {} }, "rename", ["find_customer"]),
    {
      title: "Rename find_customer to the name the agent asks for",
      short: "Rename it to what the agent asks for",
    },
  );
});

test("the worst issues lead among fixes that resolve an issue, and a fix opens by its stored issue's id", () => {
  const session = model.open.filter((fix) => fix.source === "session");
  assert.equal(session[0]!.id, `session:${RETRY.id}`, "high severity first");
  assert.equal(session.at(-1)!.id, `session:${GUESSED.id}`, "low severity last");
  assert.deepEqual(
    [fixOf(RETRY).rank.score, fixOf(REPEAT).rank.score, fixOf(GUESSED).rank.score],
    [0.9, 0.6, 0.3],
  );
  assert.equal(findFix(model.open, `session:${SLOW.id}`)?.title, "Make export_report faster");
});

test("the other sources' fixes are untouched, with session issues or without", () => {
  const before = buildFixes(fixesInput());
  assert.deepEqual(buildFixes(fixesInput({ sessionIssues: [] })), before);
  assert.deepEqual(buildFixes(fixesInput({ sessionIssues: null })), before);
  assert.deepEqual(
    buildFixes(fixesInput({ sessionIssues: NO_CHANGE })),
    before,
    "issues with no change to make add nothing",
  );
  assert.deepEqual(
    model.open.filter((fix) => fix.source !== "session"),
    before.open,
  );
  assert.deepEqual(model.applied, before.applied);
  assert.deepEqual(model.failed, before.failed);
});

test("one change to one tool is one fix: two session issues share it, and a fix already open for it takes the issue", () => {
  // The same tool retried while failing, and its bare-code error added up: both ask it to fail clearly.
  const retry = issue("retry_while_failing", "issue_refund", {
    subjectKey: "issue_refund|k-other",
    error: errorOf("other", true),
    metrics: { failures: 9, maxFailures: 3, recovered: 0 },
    severity: "high",
  });
  const both = buildFixes(fixesInput({ sessionIssues: [retry, BARE] }));
  const shared = both.open.filter((fix) => fix.source === "session");
  assert.equal(shared.length, 1);
  assert.equal(shared[0]!.id, `session:${retry.id}`);
  assert.deepEqual(shared[0]!.aliases, [`session:${BARE.id}`]);
  assert.deepEqual(
    shared[0]!.issues.map((ref) => ref.id),
    [retry.id, BARE.id],
  );
  assert.ok(shared[0]!.detail.source === "session");
  assert.equal(
    shared[0]!.detail.changes.length,
    new Set([problemAdvice(sessionIssueProblem(retry)), problemAdvice(sessionIssueProblem(BARE))])
      .size,
  );
  assert.equal(
    findFix(both.open, `session:${BARE.id}`)?.id,
    shared[0]!.id,
    "either stored issue opens the fix",
  );

  // Agent health already asks notify to fail clearly: the session issue joins that fix, no second one.
  const notify = issue("retry_while_failing", "notify", {
    subjectKey: "notify|k",
    error: error("validation_failed"),
    metrics: { failures: 6, maxFailures: 3, recovered: 0 },
  });
  const joined = buildFixes(fixesInput({ sessionIssues: [notify] }));
  assert.equal(
    joined.open.some((fix) => fix.source === "session"),
    false,
  );
  const existing = joined.open.find((fix) => fix.title === "Make notify fail clearly")!;
  assert.equal(existing.source, "issue");
  assert.ok(existing.aliases.includes(`session:${notify.id}`));
  assert.equal(
    existing.issues.at(-1)!.href,
    `/project/p1/health/session-issues?days=30&peek=${encodeURIComponent("retry_while_failing:notify|k")}`,
  );
  // The fix keeps its own change and gains what the sessions show: their numbers, and what they ask for.
  assert.equal(existing.detail.source, "issue");
  assert.deepEqual(existing.session, {
    figures: sessionFixFigures(notify),
    suggestions: [sessionSuggestion(notify, "fail-clearly", { name: (id) => id })],
  });
  const joinedHtml = render(createElement(FixDetail, { fix: existing, actions: null }));
  assert.match(joinedHtml, /<h3[^>]*>What the sessions show<\/h3>/);
  assert.ok(visibleText(joinedHtml).includes(existing.session!.suggestions[0]!.what));
  assert.doesNotMatch(visibleText(joinedHtml), FORBIDDEN);
  // A fix no session issue joined says nothing about sessions.
  assert.equal(
    buildFixes(fixesInput()).open.some((fix) => fix.session !== undefined),
    false,
  );
  assert.equal(joined.open.length, buildFixes(fixesInput()).open.length);
});

test("a 7-day plan after a 30-day reading: an issue inside the week opens its Panel on 7 days, one seen only before it opens the page and says when it was last seen (RC-448)", () => {
  const now = AT;
  const inside = issue("slow_call", "export_report", {
    windowDays: 30,
    lastSeenAt: now - 2 * DAY,
    metrics: { maxMs: 48_000, maxTypicalMs: 900, overLimit: 3, overTypical: 5 },
  });
  const outside = issue("repeated_call", "list_tickets", {
    windowDays: 30,
    lastSeenAt: now - 12 * DAY,
    metrics: { maxRun: 9, duplicates: 0, sameSize: 3 },
  });
  const week = buildFixes(
    fixesInput({ sessionIssues: [inside, outside], sessionIssueWindow: { planDays: 7, now } }),
  );
  const fix = (one: SessionIssueInput) => findFix(week.open, `session:${one.id}`)!;
  const detailOf = (one: SessionIssueInput) => {
    const detail = fix(one).detail;
    assert.ok(detail.source === "session");
    return detail;
  };

  // Inside: the default week, so no `days` at all, and the Panel.
  assert.equal(
    fix(inside).issues[0]!.href,
    `/project/p1/health/session-issues?peek=${encodeURIComponent("slow_call:export_report")}`,
  );
  assert.equal(detailOf(inside).caveat, null);
  // Outside: the page, no Panel that could not open, and the fix says when it was last seen.
  assert.equal(fix(outside).issues[0]!.href, "/project/p1/health/session-issues");
  assert.equal(
    detailOf(outside).caveat,
    "Last seen on Oct 8, 2026, earlier than the 7 days Session issues shows on your plan.",
  );
  assert.equal(lastSeenNote(outside, 7), detailOf(outside).caveat);
  // The fix itself is still there, with its change and its numbers.
  assert.equal(fix(outside).title, "Let one call to list_tickets cover the run");
  assert.equal(detailOf(outside).figures.length, 4);
  // No link asks for more than the plan allows.
  for (const one of week.open.flatMap((open) => open.issues))
    assert.doesNotMatch(one.href, /days=(30|90)/);
  const html = render(createElement(FixDetail, { fix: fix(outside), actions: null }));
  assert.ok(
    visibleText(html).includes(
      "Last seen on Oct 8, 2026, earlier than the 7 days Session issues shows on your plan.",
    ),
    "said in the Panel",
  );
  assert.ok(html.includes('href="/project/p1/health/session-issues"'));

  // The window a link takes: the run's, cut to the plan, widened only as far as the plan allows to reach the last sighting.
  const at = (daysAgo: number, windowDays = 30) => ({
    windowDays,
    lastSeenAt: now - daysAgo * DAY,
  });
  assert.deepEqual(sessionIssueLink(at(2), { planDays: 7, now }), { days: 7, visible: true });
  assert.deepEqual(sessionIssueLink(at(12), { planDays: 7, now }), { days: 7, visible: false });
  assert.deepEqual(sessionIssueLink(at(12), { planDays: 30, now }), { days: 30, visible: true });
  assert.deepEqual(sessionIssueLink(at(40, 90), { planDays: 30, now }), {
    days: 30,
    visible: false,
  });
  assert.deepEqual(sessionIssueLink(at(40, 90), { planDays: 90, now }), {
    days: 90,
    visible: true,
  });
  // A quick first week on a longer plan, read again later: the link widens to the window that still holds it.
  assert.deepEqual(sessionIssueLink(at(3, 7), { planDays: 90, now }), { days: 7, visible: true });
  assert.deepEqual(sessionIssueLink(at(20, 7), { planDays: 90, now }), { days: 30, visible: true });
  assert.deepEqual(sessionIssueLink(at(120, 7), { planDays: 90, now }), {
    days: 7,
    visible: false,
  });
  // With no plan given, the run's own window stands, as before.
  assert.deepEqual(sessionIssueLink(at(12)), { days: 30, visible: true });
  assert.deepEqual(sessionIssueLink(at(12), null), { days: 30, visible: true });
  // The links to its sessions reach the oldest of them: up to the issue's window before its last sighting.
  const examples = (seen: ReturnType<typeof at>, planDays: number) =>
    sessionExamplesDays(seen, sessionIssueLink(seen, { planDays, now }), { planDays, now });
  assert.equal(examples(at(2, 7), 90), 30); // seen 2 days ago over 7: sessions from 9 days ago
  assert.equal(examples(at(0, 7), 90), 7);
  assert.equal(examples(at(7, 7), 90), 30); // a week-old reading: its sessions are older than a week
  assert.equal(examples(at(2, 30), 90), 90);
  assert.equal(examples(at(2, 30), 30), 30); // never past the plan
  assert.equal(sessionExamplesDays(at(2, 7), { days: 7, visible: true }), 7); // no plan given

  // A session issue that joins a fix already open links the same way.
  const notify = issue("retry_while_failing", "notify", {
    subjectKey: "notify|k",
    error: error("validation_failed"),
    windowDays: 30,
    lastSeenAt: now - 12 * DAY,
    metrics: { failures: 6, maxFailures: 3, recovered: 0 },
  });
  const joined = buildFixes(
    fixesInput({ sessionIssues: [notify], sessionIssueWindow: { planDays: 7, now } }),
  );
  assert.equal(
    joined.open.find((open) => open.title === "Make notify fail clearly")!.issues.at(-1)!.href,
    "/project/p1/health/session-issues",
  );
});

const ROUTER = {
  back() {},
  forward() {},
  prefetch() {},
  push() {},
  replace() {},
  refresh() {},
  hmrRefresh() {},
} as unknown as AppRouterInstance;
function render(node: ReactElement): string {
  return renderToStaticMarkup(
    createElement(
      AppRouterContext.Provider,
      { value: ROUTER },
      createElement(
        PathnameContext.Provider,
        { value: "/project/p1/improvement/fixes" },
        createElement(SearchParamsContext.Provider, { value: new URLSearchParams() }, node),
      ),
    ),
  );
}
const visibleText = (html: string) =>
  html
    .replace(/<style>[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

test("the Panel: the issue it resolves with its link, its numbers, and the change", () => {
  const fix = fixOf(RETRY);
  const html = render(createElement(FixDetail, { fix, actions: null }));
  const text = visibleText(html);
  assert.match(html, /data-fix-source="session"/);
  assert.match(html, /<h3[^>]*>The issue it resolves<\/h3>/);
  assert.ok(
    html.includes(
      `href="/project/p1/health/session-issues?days=30&amp;peek=${encodeURIComponent(`retry_while_failing:${RETRY.subjectKey}`)}"`,
    ),
    "the issue on Session issues, its Panel open",
  );
  assert.ok(text.includes("Retry loop"));
  assert.ok(text.includes(problemSummary(sessionIssueProblem(RETRY))));
  assert.match(html, /<h3[^>]*>Its numbers<\/h3>/);
  assert.match(html, /data-fix-session-figures="4"/);
  assert.match(text, /Sessions 12 Calls 24 Tool time 1\.6 min Model cost \$1\.50/);
  assert.match(html, /<h3[^>]*>The change<\/h3>/);
  // The change as a sentence, its steps, the rule behind it and the number that should drop.
  const suggestion = sessionSuggestion(RETRY, "fail-clearly", { name: (id) => id });
  for (const part of [suggestion.what, ...suggestion.steps, suggestion.rule, suggestion.watch])
    assert.ok(text.includes(part), part);
  assert.match(text, /The rule .* Should drop /);
  assert.doesNotMatch(text, FORBIDDEN);
  assert.doesNotMatch(html, /text-\[(?:9|10|11)(?:\.\d+)?px\]|class="[^"]*\buppercase\b/);
  // No cost sent: three figures, and nothing said about a cost.
  const noCost = render(createElement(FixDetail, { fix: fixOf(SLOW), actions: null }));
  assert.match(noCost, /data-fix-session-figures="3"/);
  assert.doesNotMatch(visibleText(noCost), /Model cost/);
});

test("an error the rules cannot classify has a fix only when a decision model picked one, and its Panel says so", () => {
  const unclear = issue("error_group", "update_document", {
    subjectKey: "update_document|k-other",
    error: errorOf("other"),
  });
  assert.equal(sessionIssueFixKind(unclear), null);
  assert.equal(
    findFix(buildFixes(fixesInput({ sessionIssues: [unclear] })).open, `session:${unclear.id}`),
    null,
  );
  const decided = {
    ...unclear,
    hint: { decided: { fix: "tell-apart" as const, probability: 0.91 } },
  };
  assert.equal(sessionIssueFixKind(decided), "tell-apart");
  const fix = findFix(
    buildFixes(fixesInput({ sessionIssues: [decided] })).open,
    `session:${unclear.id}`,
  );
  assert.ok(fix && fix.detail.source === "session");
  assert.deepEqual(
    [fix.kind, fix.group, fix.detail.suggestions?.[0]?.basis],
    ["tell-apart", "descriptions", "model"],
  );
  const html = render(createElement(FixDetail, { fix, actions: null }));
  assert.match(html, /data-fix-suggestion="model"/);
  assert.match(
    visibleText(html),
    /The rules could not tell what kind of error this is\. A decision model picked the kind of fix from the error's words\./,
  );
  assert.doesNotMatch(visibleText(html), FORBIDDEN);
  // A bare code is never the model's to decide: it asks the tool to say why.
  assert.equal(sessionIssueFixKind({ ...decided, error: errorOf("other", true) }), "fail-clearly");
});

/** A catalog that does not state the limit, and does not name the other tool. */
const CATALOG: readonly CatalogTool[] = [
  {
    id: "update_doc",
    name: "update_doc",
    description: "Change a document.",
    inputSchema: {
      type: "object",
      properties: { description: { type: "string" }, tags: { type: "array" } },
    },
  },
  {
    id: "download_document",
    name: "download_document",
    description: "Download a file.",
    inputSchema: {},
  },
  {
    id: "get_document_content",
    name: "get_document_content",
    description: "Read a document's text.",
    inputSchema: {},
  },
];
const BIG = { scopeSessions: 60, toolCalls: 400, toolFailures: 40, coveredDays: 30 };
const spoken = (
  tool: string,
  message: string,
  over: Partial<SessionIssueInput> = {},
): SessionIssueInput => {
  const hint = errorHint(message);
  return issue("error_group", tool, {
    subjectKey: `${tool}|k`,
    error: fingerprintError(message),
    ...(hint ? { hint } : {}),
    metrics: BIG,
    ...over,
  });
};

test("code-free fixes: only what an error's own words give is a fix; every pattern in the traces stays an issue", () => {
  const limit = spoken("update_doc", "Description must be 10000 characters or less");
  const other = spoken(
    "download_document",
    "It may be a text-only document, use get_document_content to read its text instead.",
  );
  const account = spoken(
    "link_pr",
    "No valid GitHub token available. Please connect your GitHub account.",
  );
  const only = (
    issues: readonly SessionIssueInput[],
    catalog: readonly CatalogTool[] | undefined = CATALOG,
  ) =>
    buildFixes(
      fixesInput({ sessionIssues: issues, provenOnly: true, ...(catalog ? { catalog } : {}) }),
    );
  const model = only([limit, other, account]);
  const what = (one: SessionIssueInput) => {
    const fix = findFix(model.open, `session:${one.id}`);
    return fix?.detail.source === "session"
      ? [fix.kind, fix.detail.suggestions?.[0]?.what, fix.detail.suggestions?.[0]?.undo]
      : null;
  };
  // The schema's own spelling of the argument, the number from the message, and how to take each change back.
  assert.deepEqual(what(limit), [
    "schema",
    "State the 10,000-character limit on description in update_doc's input schema.",
    "Remove maxLength and the sentence from description's description.",
  ]);
  assert.deepEqual(what(other), [
    "tell-apart",
    "Say in download_document's description when to use get_document_content instead.",
    "Remove the sentence from download_document's description.",
  ]);
  assert.deepEqual(what(account), [
    "connect",
    "Connect GitHub for the people who use this agent: link_pr cannot run without it.",
    "Disconnect GitHub.",
  ]);

  // Every kind found by a pattern, whatever proof it carries: no fix.
  const proofs = {
    stepFirstCalls: 635,
    stepFirstRate: 0.01,
    withoutStepCalls: 156,
    withoutStepRate: 0.29,
    segment: "codex",
    otherSegments: "claude",
    rate: 0.3,
    otherRate: 0,
    segmentFailures: 40,
    fastRejectShare: 1,
    nextWorked: 40,
    measure: "failures",
    before: 0.02,
    after: 0.4,
    beforeCalls: 500,
    duplicates: 50,
    resent: 50,
    failed: 50,
    rejectedAtOnceShare: 1,
    recovered: 24,
    afterFailureShare: 1,
    occurrences: 50,
    maxSessions: 9,
  };
  const patterns = PROBLEM_KINDS.map((kind) =>
    issue(kind, `tool_${kind}`, {
      calls: 24,
      occurrences: 24,
      metrics: { ...BIG, ...proofs },
      ...(kind === "error_group" ? { error: fingerprintError("validation_failed") } : {}),
    }),
  );
  assert.deepEqual(
    only(patterns).open.filter((fix) => fix.source === "session"),
    [],
  );
  // Errors whose words name no change, or a change that needs the code.
  for (const message of [
    "Internal server error",
    "Order not found",
    "Rate limit exceeded",
    "Invalid statusKey or statusId",
    "You are not allowed to do this",
    "Something odd happened",
  ]) {
    assert.deepEqual(
      only([spoken("update_doc", message)]).open.filter((fix) => fix.source === "session"),
      [],
      message,
    );
  }
});

test("a code-free fix is withheld when the catalog can't show it is missing, or shows it is already there", () => {
  const limit = spoken("update_doc", "Description must be 10000 characters or less");
  const other = spoken(
    "download_document",
    "It may be a text-only document, use get_document_content to read its text instead.",
  );
  const open = (one: SessionIssueInput, catalog: readonly CatalogTool[]) =>
    buildFixes(fixesInput({ sessionIssues: [one], provenOnly: true, catalog })).open.some(
      (fix) => fix.id === `session:${one.id}`,
    );
  const doc = (over: Partial<CatalogTool>): CatalogTool[] => [{ ...CATALOG[0]!, ...over }];
  assert.equal(open(limit, [...CATALOG]), true);
  assert.equal(open(limit, []), false, "no catalog");
  assert.equal(
    open(limit, doc({ inputSchema: { properties: { title: { type: "string" } } } })),
    false,
    "no such argument",
  );
  assert.equal(
    open(limit, doc({ inputSchema: { properties: { description: { type: "object" } } } })),
    false,
    "not a string",
  );
  assert.equal(
    open(
      limit,
      doc({ inputSchema: { properties: { description: { type: "string", maxLength: 10_000 } } } }),
    ),
    false,
    "already in the schema",
  );
  assert.equal(
    open(limit, doc({ description: "Change a document (up to 10,000 characters)." })),
    false,
    "already in the description",
  );
  assert.equal(
    open(limit, doc({ description: "Holds 100000 documents." })),
    true,
    "another number is not this limit",
  );
  assert.equal(open(other, [...CATALOG]), true);
  assert.equal(
    open(
      other,
      CATALOG.filter((tool) => tool.id !== "get_document_content"),
    ),
    false,
    "the other tool is not in the catalog",
  );
  assert.equal(
    open(
      other,
      CATALOG.map((tool) =>
        tool.id === "download_document"
          ? { ...tool, description: "Download a file. For text use get_document_content." }
          : tool,
      ),
    ),
    false,
    "already said",
  );
  // Too small for a row: no fix either.
  assert.equal(open({ ...limit, calls: 6 }, [...CATALOG]), false);
});

test("code-free fixes: a draft is offered only as a rewrite that replays better, for an open issue that says the tool is not found", () => {
  // Owned: a draft arrives told as a `DraftFixInput`; its `detail.replay` is the backtest's verdict.
  const base = CRAFTS.find((draft) => draft.kind === "rewrite_tool")!;
  const replayed = (verdict: "better" | "same" | "worse" | null) => ({
    ...base,
    detail: { ...base.detail, replay: verdict === null ? null : { verdict, delta: null } },
  });
  const rewrite = replayed("better");
  const missed = {
    kind: "buried_tool",
    subjectKind: "tool",
    toolIds: ["lookup_order"],
    taskId: null,
  };
  assert.equal(craftOffered(rewrite, [missed]), true);
  assert.equal(craftOffered(rewrite, []), false, "no issue to belong to");
  assert.equal(craftOffered(rewrite, [{ ...missed, toolIds: ["another_tool"] }]), false);
  assert.equal(craftOffered(rewrite, [{ ...missed, kind: "error_loop" }]), false, "another cause");
  assert.equal(craftOffered(replayed(null), [missed]), false, "not replayed");
  assert.equal(craftOffered(replayed("same"), [missed]), false, "not clearly better");
  for (const kind of CRAFT_KINDS.filter((one) => one !== "rewrite_tool"))
    assert.equal(craftOffered({ ...rewrite, kind }, [missed]), false, kind);
  // Off: every draft, as before; on: only what is offered, and no fix of Agent health's own.
  assert.ok(
    buildFixes(fixesInput({ drafts: CRAFTS })).open.filter((fix) => fix.source === "craft")
      .length >= 3,
  );
  const on = buildFixes(fixesInput({ drafts: CRAFTS, provenOnly: true }));
  assert.deepEqual(
    on.open.filter(
      (fix) => fix.source === "craft" || fix.source === "issue" || fix.source === "intent",
    ),
    [],
  );
});

test("a tool that never works is to be made to work first, and retired only if the agent does not need it", () => {
  const titles = sessionFixTitles(
    { kind: "never_works", error: null, metrics: {}, hint: null } as unknown as Parameters<
      typeof sessionFixTitles
    >[0],
    "retire",
    ["send_report"],
  );
  assert.deepEqual(titles, {
    title: "Make send_report work, or retire it",
    short: "Make it work, or retire it",
  });
});
