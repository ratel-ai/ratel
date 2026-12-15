// First: lets node load the components' stylesheet imports, and gives the router contexts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { IssueStory } from "@/components/console/session-issues/IssueStory";
import { whatHappened } from "@/components/console/session-issues/story-copy";
import { fingerprintError } from "@/lib/readings/trace-problems/fingerprint";
import { findSessionIssue, parseProblemId } from "@/lib/readings/trace-problems/session-issue";
import { type SessionBuilder, TEST_T0, testSession } from "@/lib/readings/trace-problems/testing";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import { buildTimelines, MODEL_CALL_TYPE } from "@/lib/readings/trace-problems/timeline";
import type { ProblemEventRow } from "@/lib/readings/trace-problems/types";
import { attributeValues, render, visibleText } from "@/lib/views/tasks/test-support";
import { issueSessionHref, parseIssueParam, parseIssueTime, problemPeekHref } from "./paths";
import { issueTimeWindow, type SessionIssueMarks, unavailableSessionIssue } from "./session-marks";
import { type StoryStep, storyLines, storySteps, type TextRow } from "./session-story";

/**
 * A session opened from an issue: which of the session's events an issue is
 * made of (a retry run, a repeated run, a slow call, an error), the session
 * told in order around it with those steps marked, and what happened said in
 * a few sentences. Session issues' own page: the Tasks session page is left
 * as it was.
 */

const PROJECT = "22222222-2222-4222-8222-222222222222";
const ROOT = `/project/${PROJECT}`;
const HOUR = 3_600_000;
/** The defaults, whatever the environment says. */
const T = resolveProblemThresholds({});
const REJECTED = "validation_failed: due_date must be an ISO date";
const rejectedKey = fingerprintError(REJECTED).key;

const timelineOf = (builder: SessionBuilder) => buildTimelines(builder.rows)[0]!;
const find = (builder: SessionBuilder, id: string, medians?: ReadonlyMap<string, number>) =>
  findSessionIssue(timelineOf(builder), id, { thresholds: T, ...(medians ? { medians } : {}) });
/** The event ids of the calls at these positions of the session. */
const eventsAt = (builder: SessionBuilder, positions: readonly number[]) =>
  positions.map((position) => timelineOf(builder).calls[position]!.eventId);

/** save fails three times in a row (a read between), works, and fails once more much later. */
const retried = () =>
  testSession("ses-retry")
    .call("save", { error: REJECTED })
    .call("read")
    .call("save", { error: REJECTED })
    .call("save", { error: REJECTED })
    .call("save")
    .call("save", { error: REJECTED, gapMs: 2 * HOUR });

test("a retry run: the failures of the run are the issue's events, a later lone failure is not", () => {
  const s = retried();
  const issue = find(s, `retry_while_failing:save|${rejectedKey}`);
  assert.ok(issue);
  assert.equal(issue.kind, "retry_while_failing");
  assert.deepEqual(issue.toolIds, ["save"]);
  assert.equal(issue.occurrences, 1);
  assert.deepEqual(issue.eventIds, eventsAt(s, [0, 2, 3]));
  assert.equal(issue.error?.key, rejectedKey);
  // Every occurrence a detector finds carries the events it is made of.
  assert.ok(
    issue.eventIds.every((id) =>
      s.rows.some((row) => row.id === id && row.type === "invoke_error"),
    ),
  );
});

test("an error: every failed call of that tool and cause, whichever run it was in; a burst marks the same calls", () => {
  const s = retried()
    .call("save", { error: "permission denied for workspace 4411" })
    .call("send", { error: REJECTED });
  const group = find(s, `error_group:save|${rejectedKey}`);
  assert.ok(group);
  assert.deepEqual(group.eventIds, eventsAt(s, [0, 2, 3, 5]));
  assert.equal(group.occurrences, 4);
  assert.deepEqual(group.toolIds, ["save"]);
  assert.equal(group.error?.template, fingerprintError(REJECTED).template);
  // Which failures fell inside a burst takes the other sessions: all of that cause are marked.
  assert.deepEqual(find(s, `error_burst:save|${rejectedKey}`)?.eventIds, group.eventIds);
  // The same message from another tool is another error.
  assert.deepEqual(find(s, `error_group:send|${rejectedKey}`)?.eventIds, eventsAt(s, [7]));
});

test("a repeated run: the calls of the run, not a call of the same tool outside it", () => {
  const s = testSession("ses-repeat").calls(5, "list").call("get").call("list");
  const issue = find(s, "repeated_call:list");
  assert.ok(issue);
  assert.deepEqual(issue.eventIds, eventsAt(s, [0, 1, 2, 3, 4]));
  // Two runs in one session are both marked.
  const twice = testSession("ses-repeat-2").calls(4, "list").call("get").calls(4, "list");
  const both = find(twice, "repeated_call:list");
  assert.equal(both?.occurrences, 2);
  assert.deepEqual(both?.eventIds, eventsAt(twice, [0, 1, 2, 3, 5, 6, 7, 8]));
});

test("a slow call: over the limit whatever the tool, or far over what the tool usually takes over the window", () => {
  const s = testSession("ses-slow")
    .call("export", { ms: 400 })
    .call("export", { ms: 45_000 })
    .call("export", { ms: 8_000 })
    .call("read", { ms: 8_000 });
  // The session alone has too few calls to say what is usual: only the limit decides.
  assert.deepEqual(find(s, "slow_call:export")?.eventIds, eventsAt(s, [1]));
  // With the window's median, the call at 16 times it is slow too.
  assert.deepEqual(
    find(s, "slow_call:export", new Map([["export", 500]]))?.eventIds,
    eventsAt(s, [1, 2]),
  );
  assert.equal(find(s, "slow_call:read"), null);
  assert.deepEqual(find(s, "slow_call:read", new Map([["read", 500]]))?.eventIds, eventsAt(s, [3]));
});

test("searches in a row are marked by their own events, and large arguments by each call that sent them", () => {
  const searching = testSession("ses-search").search().search().search().call("read");
  const run = find(searching, "search_run:search");
  assert.deepEqual(
    run?.eventIds,
    searching.rows.filter((row) => row.type === "search").map((row) => row.id),
  );
  const large = testSession("ses-large")
    .call("write", { bytes: 400_000 })
    .call("write", { bytes: 50 })
    .call("write", { bytes: 410_000 });
  assert.deepEqual(find(large, "large_arguments:write")?.eventIds, eventsAt(large, [0, 2]));
});

test("an id that names no kind, or an issue the session does not have, is not found", () => {
  assert.equal(parseProblemId("nonsense"), null);
  assert.equal(parseProblemId("made_up:save"), null);
  assert.equal(parseProblemId("repeated_call:"), null);
  assert.deepEqual(parseProblemId("guessed_tool:skill:triage>read"), {
    kind: "guessed_tool",
    subjectKey: "skill:triage>read",
  });
  const s = retried();
  for (const id of [
    "nonsense",
    "made_up:save",
    "repeated_call:save",
    "retry_while_failing:read|none",
    `error_group:read|${rejectedKey}`,
    "slow_call:save",
  ]) {
    assert.equal(find(s, id), null, id);
  }
  assert.deepEqual(unavailableSessionIssue("repeated_call:list"), {
    state: "unavailable",
    id: "repeated_call:list",
    kind: "repeated_call",
  });
  assert.deepEqual(unavailableSessionIssue("nonsense"), {
    state: "unavailable",
    id: "nonsense",
    kind: null,
  });
});

test("the URL: the issue, its window and when it happened ride on the link to Session issues' own session page", () => {
  assert.equal(
    issueSessionHref(PROJECT, "s 1", { issue: "repeated_call:list", days: 30, at: 1794788663113 }),
    `${ROOT}/health/session-issues/sessions/s%201?issue=repeated_call%3Alist&days=30&at=1794788663113`,
  );
  assert.equal(
    issueSessionHref(PROJECT, "s1", { issue: "repeated_call:list", days: 7 }),
    `${ROOT}/health/session-issues/sessions/s1?issue=repeated_call%3Alist`,
  );
  assert.equal(parseIssueParam(" repeated_call:list "), "repeated_call:list");
  assert.equal(parseIssueParam(["slow_call:export", "x"]), "slow_call:export");
  assert.equal(parseIssueParam(undefined), null);
  assert.equal(parseIssueParam("x".repeat(401)), null);
  assert.equal(parseIssueTime("1794788663113"), 1794788663113);
  for (const bad of ["", "12", "soon", "1794788663113x"])
    assert.equal(parseIssueTime(bad), null, bad);
  // Read around when it happened, half a day either side.
  assert.deepEqual(issueTimeWindow(TEST_T0), {
    from: new Date(TEST_T0 - 12 * HOUR),
    to: new Date(TEST_T0 + 12 * HOUR),
  });
});

/** What the events of a session say, as the story's read returns it. */
const text = (id: string, over: Partial<TextRow> = {}): TextRow => ({
  id,
  type: "search",
  at_ms: TEST_T0,
  query: null,
  hits: null,
  prompt: null,
  trace_id: null,
  ...over,
});
const found = (
  builder: SessionBuilder,
  id: string,
  texts: readonly TextRow[] = [],
): SessionIssueMarks => {
  const issue = find(builder, id)!;
  return {
    state: "found",
    ...issue,
    steps: storySteps(timelineOf(builder), new Set(issue.eventIds), texts),
  };
};
const story = (marks: SessionIssueMarks) =>
  render(
    createElement(IssueStory, {
      projectId: PROJECT,
      marks,
      backHref: problemPeekHref(PROJECT, { days: 30 }, marks.id),
      names: {},
    }),
    { pathname: `${ROOT}/health/session-issues/sessions/ses-1` },
  );
const count = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length;

test("the story: the session's calls and searches in order, the issue's marked, a search with its words and first hits, a prompt said once", () => {
  const s = testSession("ses-story")
    .search()
    .call("save", { error: REJECTED })
    .model(100, 10)
    .call("save");
  const timeline = timelineOf(s);
  const search = timeline.steps[0]!;
  assert.equal(search.kind, "search");
  const searchId = search.kind === "search" ? search.search.eventId : "";
  const modelRows = s.rows.filter((row) => row.type === "otlp_model_call");
  const steps = storySteps(timeline, new Set([timeline.calls[0]!.eventId]), [
    text(searchId, {
      query: "save the order",
      hits: "save,save_draft,archive",
      trace_id: "trace-1",
    }),
    ...modelRows.map((row) =>
      text(row.id, { type: "otlp_model_call", at_ms: row.at, prompt: "Please save my order" }),
    ),
    text("other-model", {
      type: "otlp_model_call",
      at_ms: modelRows[0]!.at + 1,
      prompt: "Please save my order",
    }),
  ]);
  assert.deepEqual(
    steps.map((step) =>
      step.kind === "ask"
        ? `ask:${step.text}`
        : step.kind === "search"
          ? `search:${step.query}:${step.hits.join("|")}:${step.traceId}`
          : `call:${step.toolId}:${step.outcome}:${step.issue}`,
    ),
    [
      "search:save the order:save|save_draft|archive:trace-1",
      "call:save:error:true",
      "ask:Please save my order",
      "call:save:ok:false",
    ],
    "the prompt once, though two model calls sent it",
  );
});

test("the story keeps three steps either side of the issue's, the user's last ask before it, and folds the rest", () => {
  const step = (n: number, issue = false): StoryStep => ({
    kind: "call",
    id: `e${n}`,
    at: n,
    toolId: "t",
    outcome: "ok",
    tookMs: 1,
    error: null,
    argsBytes: null,
    issue,
    traceId: null,
  });
  const steps: StoryStep[] = [
    { kind: "ask", id: "a", at: 0, text: "help", traceId: null },
    ...Array.from({ length: 14 }, (_, n) => step(n + 1, n + 1 === 9)),
  ];
  assert.deepEqual(
    storyLines(steps).map((line) =>
      "folded" in line
        ? `+${line.folded}`
        : line.step.kind === "ask"
          ? "ask"
          : line.step.kind === "call" && line.step.issue
            ? `[${line.step.id}]`
            : line.step.id,
    ),
    ["ask", "+5", "e6", "e7", "e8", "[e9]", "e10", "e11", "e12", "+2"],
  );
});

test("what happened, in a sentence: the call, what came back and how fast, and what the agent did next", () => {
  const s = retried();
  const error = found(s, `error_group:save|${rejectedKey}`);
  assert.ok(error.state === "found");
  assert.equal(
    whatHappened("error_group", error.steps)?.replace(/\s/g, " "),
    "The agent called save, and it failed after 100 ms: “validation_failed: due_date must be an ISO date”. Then it moved on to read.",
  );
  const retry = found(s, `retry_while_failing:save|${rejectedKey}`);
  assert.ok(retry.state === "found");
  assert.match(
    whatHappened("retry_while_failing", retry.steps)!,
    /^The agent called save \d+ times in a row, and each time it failed/,
  );
  const searches = testSession("ses-search").search().search().search().call("save");
  const timeline = timelineOf(searches);
  const ids = timeline.steps.flatMap((step) =>
    step.kind === "search" ? [step.search.eventId] : [],
  );
  const steps = storySteps(
    timeline,
    new Set(ids),
    ids.map((id, n) => text(id, { query: `find a tool ${n + 1}` })),
  );
  assert.equal(
    whatHappened("search_run", steps),
    "The agent searched 3 times in a row without calling a tool: “find a tool 1”, “find a tool 2”, “find a tool 3”. Then it moved on to save.",
  );
});

test("the issue's page: what happened, the session in order with the issue marked, each call opening its raw event; no messages said so", () => {
  const s = retried();
  const html = story(found(s, `retry_while_failing:save|${rejectedKey}`));
  const words = visibleText(html);
  assert.match(html, /data-story="found"/);
  assert.match(html, /data-story-kind="retry_while_failing"/);
  assert.match(html, /data-story-sentence=""/);
  assert.equal(count(html, /data-story-issue="true"/g), 3);
  assert.equal(count(html, /, part of the issue</g), 3, "said to a screen reader too");
  // Each call opens its raw event, as the SDK sent it; without a trace there is no conversation to open.
  assert.equal(count(html, /data-story-event=""/g), count(html, /data-story-step="call"/g));
  assert.match(html, new RegExp(`href="${ROOT}/settings/developer\\?event=[^"]+"`));
  assert.doesNotMatch(html, /data-story-trace=/);
  // The agent sends no prompts here: the page says the conversation is not in these traces.
  assert.match(html, /data-story-no-messages=""/);
  assert.match(words, /Failed in/);
  assert.ok(
    html.includes(
      `href="${problemPeekHref(PROJECT, { days: 30 }, `retry_while_failing:save|${rejectedKey}`).replace(/&/g, "&amp;")}"`,
    ),
    "back to the issue",
  );
  assert.ok(
    !attributeValues(html).some((value) => value.includes("due_date")),
    "an error's words are never in an attribute",
  );
});

test("the issue's page: a step with a trace opens its conversation, and a prompt is shown as what the user asked", () => {
  const s = testSession("ses-asked")
    .model(100, 10)
    .call("save", { error: REJECTED })
    .call("save", { error: REJECTED })
    .call("save", { error: REJECTED })
    .call("save");
  const timeline = timelineOf(s);
  const model = s.rows.find((row) => row.type === "otlp_model_call")!;
  const issue = find(s, `retry_while_failing:save|${rejectedKey}`)!;
  const steps = storySteps(timeline, new Set(issue.eventIds), [
    text(model.id, {
      type: "otlp_model_call",
      at_ms: model.at,
      prompt: "Move the due date to Friday",
      trace_id: "run-7",
    }),
    text(timeline.calls[0]!.eventId, { type: "invoke_error", trace_id: "run-7" }),
  ]);
  const html = story({ state: "found", ...issue, steps });
  assert.match(visibleText(html), /User asked Move the due date to Friday/);
  assert.match(html, new RegExp(`href="${ROOT}/traces/run-7"`));
  assert.doesNotMatch(html, /data-story-no-messages/);
});

test("the issue's page: an issue not in the session, or a read that failed, says so in one line with the way back", () => {
  const notFound = story({ state: "not_found", id: "repeated_call:save", kind: "repeated_call" });
  assert.match(notFound, /data-story="not_found"/);
  assert.match(visibleText(notFound), /This issue is not in this session/);
  assert.match(notFound, /data-story-back=""/);
  const failed = story(unavailableSessionIssue("repeated_call:save"));
  assert.match(failed, /data-story="unavailable"/);
  assert.match(
    visibleText(failed),
    /Couldn't read this session's events|Couldn&#x27;t read this session&#x27;s events/,
  );
});

test("a failure answered at once is said to have come back before any work", () => {
  const s = testSession("ses-fast").call("save", { error: REJECTED, ms: 1 }).call("save");
  const issue = find(s, `error_group:save|${rejectedKey}`)!;
  const steps = storySteps(timelineOf(s), new Set(issue.eventIds), []);
  assert.equal(
    whatHappened("error_group", steps),
    "The agent called save, and it failed at once, before doing any work: “validation_failed: due_date must be an ISO date”. Then it called save again, and that worked.",
  );
});

test("a tool that never works, read across sessions: in one session, its failed calls there", () => {
  const s = testSession("ses-broken")
    .call("send", { error: REJECTED })
    .call("read")
    .call("send", { error: REJECTED })
    .call("send");
  const issue = find(s, "never_works:send");
  assert.ok(issue);
  assert.equal(issue.kind, "never_works");
  assert.deepEqual(issue.toolIds, ["send"]);
  assert.deepEqual(issue.eventIds, eventsAt(s, [0, 2]));
  assert.equal(issue.occurrences, 2);
  // A session where the tool did not fail holds none of it.
  assert.equal(find(testSession("ses-ok").call("send"), "never_works:send"), null);
});

/** One session of runs (traces): each a model call, its tool calls, then a last model call that answers or is cut off. */
function runsSession(runs: readonly { calls: number; cut: boolean; failed?: boolean }[]) {
  const rows: ProblemEventRow[] = [];
  const blank = {
    sessionId: "ses-runs",
    invocationId: null,
    toolId: null,
    tookMs: null,
    error: null,
    argsBytes: null,
    argHash: null,
    requestedToolId: null,
    model: null,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
  };
  runs.forEach((run, i) => {
    const traceId = `t${i}`;
    const at = TEST_T0 + i * 10 * 60_000;
    rows.push({
      ...blank,
      id: `${traceId}-m0`,
      type: MODEL_CALL_TYPE,
      at,
      traceId,
      model: "m",
      finishReason: "tool-calls",
      inputTokens: 900,
      outputTokens: 40,
    } as ProblemEventRow);
    for (let k = 0; k < run.calls; k += 1) {
      const failed = run.failed === true && k === 0;
      rows.push({
        ...blank,
        id: `${traceId}-${k}`,
        type: failed ? "invoke_error" : "invoke_end",
        at: at + 100 + k * 1_000,
        toolId: "read",
        tookMs: 500,
        error: failed ? REJECTED : null,
        traceId,
      } as ProblemEventRow);
    }
    rows.push({
      ...blank,
      id: `${traceId}-m1`,
      type: MODEL_CALL_TYPE,
      at: at + 100 + run.calls * 1_000,
      traceId,
      model: "m",
      ...(run.cut
        ? { finishReason: null, inputTokens: null, outputTokens: null }
        : { finishReason: "stop", inputTokens: 1_200, outputTokens: 80 }),
    } as ProblemEventRow);
  });
  return buildTimelines(rows)[0]!;
}

test("runs that ended without an answer, read across sessions: in one session, the calls of its cut-off runs", () => {
  const timeline = runsSession([
    { calls: 2, cut: false },
    { calls: 3, cut: true },
    // Ended on a failed call: the error issues read it, not this one.
    { calls: 2, cut: true, failed: true },
  ]);
  const issue = findSessionIssue(timeline, "run_no_answer:runs", { thresholds: T });
  assert.ok(issue);
  assert.equal(issue.kind, "run_no_answer");
  assert.equal(issue.occurrences, 1);
  assert.deepEqual(issue.eventIds, ["t1-0", "t1-1", "t1-2"]);
  // Every run answered: none of it here.
  assert.equal(
    findSessionIssue(runsSession([{ calls: 2, cut: false }]), "run_no_answer:runs", {
      thresholds: T,
    }),
    null,
  );
  // A cut-off run with no tool call has nothing to mark: the page shows the session whole instead.
  assert.equal(
    findSessionIssue(runsSession([{ calls: 0, cut: true }]), "run_no_answer:runs", {
      thresholds: T,
    }),
    null,
  );
});

test("the issue's page: one of an issue's examples that one session can't mark is shown whole, and says why", () => {
  const s = testSession("ses-example").call("save").call("read").call("save");
  const steps = storySteps(timelineOf(s), new Set(), []);
  const html = story({
    state: "example",
    id: "time_limit_cut:runs",
    kind: "time_limit_cut",
    steps,
  });
  assert.match(html, /data-story="example"/);
  assert.match(visibleText(html), /One of this issue's examples|One of this issue&#x27;s examples/);
  assert.doesNotMatch(visibleText(html), /This issue is not in this session/);
  // Every step is listed, none folded and none marked.
  assert.match(html, new RegExp(`data-story-steps="${steps.length}"`));
  assert.doesNotMatch(html, /other steps?</);
  assert.match(html, /data-story-back=""/);
});
