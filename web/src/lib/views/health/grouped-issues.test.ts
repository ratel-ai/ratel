import assert from "node:assert/strict";
import test from "node:test";
import {
  firstNote,
  groupedIssues,
  groupedParetoLead,
  groupedParetoSentence,
  shownTitle,
} from "./grouped-issues";
import type { IssueRow } from "./issue-rows";
import type { IssueFixLink } from "./session-issues/fix-links";
import type { OneIssueListModel } from "./session-issues/one-list";
import { paretoOfCalls } from "./session-issues/one-list";

/**
 * Agent health's Issues under Ratel's groups (`sessionIssues`): today's rows, each once,
 * under the group its kind belongs to; session issues only with a proven fix; one sentence.
 */

const row = (key: string, kind: string, points?: number, memberIds = [key]): IssueRow =>
  ({
    key,
    peek: key,
    memberIds,
    anchors: memberIds.map((id) => `signal-${id}`),
    kind,
    title: key,
    tone: "fix_now",
    tools: { shown: [], more: 0, count: null },
    scope: null,
    task: null,
    figure: { display: "1", caption: "" },
    fixes: [],
    action: { kind: "turns" },
    turns: 1,
    ...(points === undefined ? {} : { points }),
  }) as unknown as IssueRow;

const fix = (id: string): IssueFixLink => ({
  fixId: id,
  href: `/project/p/improvement/fixes?fix=${id}`,
  title: "Raise the time limit",
  group: "reliability" as IssueFixLink["group"],
  action: "Fix",
});

function list(
  session: { id: string; group: string; calls: number | null; withFix: boolean }[],
  health: { signalId: string; calls: number | null }[],
  matched: Record<string, { signalId: string; title: string; href: string }[]> = {},
): Pick<OneIssueListModel, "page" | "health" | "fixLinks"> {
  return {
    page: {
      state: "ready",
      list: {
        view: "issues",
        rows: session.map((one) => ({
          id: one.id,
          kind: "error_group",
          error: null,
          toolIds: [`mcp__srv__${one.id}_tool`],
          group: one.group,
          waste: one.calls === null ? null : { wastedCalls: one.calls },
        })),
      },
    } as unknown as OneIssueListModel["page"],
    health: {
      rows: health.map((one) => ({
        id: `health:${one.signalId}`,
        signalId: one.signalId,
        calls: one.calls,
      })) as unknown as NonNullable<OneIssueListModel["health"]>["rows"],
      matched,
    },
    fixLinks: Object.fromEntries(
      session.filter((one) => one.withFix).map((one) => [one.id, fix(one.id)]),
    ),
  };
}

test("each of today's rows is listed once, under its kind's group; kinds kept off the list stay out", () => {
  const rows = [
    row("chain", "sequence_chain", 2),
    row("loop", "error_loop", 5),
    row("intents", "fragmented_intents"),
  ];
  const grouped = groupedIssues(rows, null, null);
  const listed = grouped.categories.flatMap((category) =>
    category.rows.map((one) => [category.level, one.key]),
  );
  assert.deepEqual(listed.sort(), [
    ["errors", "loop"],
    ["tidying", "chain"],
  ]);
  // No empty group is drawn.
  assert.ok(grouped.categories.every((category) => !category.healthy));
});

test("a session issue joins only with a proven fix, and not when a listed row with a fix already tells it", () => {
  const told = { ...row("loop", "error_loop", 5), fixes: [{ href: "x" }] } as unknown as IssueRow;
  const grouped = groupedIssues(
    [told],
    null,
    list(
      [
        { id: "s-fix", group: "outages", calls: 40, withFix: true },
        { id: "s-nofix", group: "errors", calls: 90, withFix: false },
        { id: "s-told", group: "errors", calls: 10, withFix: true },
      ],
      [{ signalId: "loop", calls: 10 }],
      { "s-told": [{ signalId: "loop", title: "loop", href: "" }] },
    ),
  );
  const session = grouped.categories.flatMap((category) =>
    category.sessionRows.map((one) => one.id),
  );
  assert.deepEqual(session, ["s-fix"]);
});

test("the sentence names the few behind most failed calls, by name, with their tool", () => {
  const byCalls = groupedIssues(
    [row("loop", "error_loop", 1)],
    null,
    list(
      [{ id: "s-fix", group: "outages", calls: 90, withFix: true }],
      [{ signalId: "loop", calls: 10 }],
    ),
  );
  // 90 of the 100 failed calls are the session issue's: it alone passes 80%.
  assert.deepEqual(byCalls.fixFirst, ["s-fix"]);
  assert.equal(
    byCalls.sentence,
    "1 issue causes 90% of the failed calls: Error · s-fix_tool. Fix it first.",
  );
});

test("only failures are ranked: chains, waits and cost never come first, and without a failed call there is no sentence", () => {
  // Chains cost points, but nothing failed: no sentence, nothing marked.
  const chains = groupedIssues(
    [row("a", "sequence_chain", 3), row("b", "workflow_fixed_chain", 1)],
    null,
    null,
  );
  assert.equal(chains.sentence, null);
  assert.deepEqual(chains.fixFirst, []);

  // A slow tool's calls and a repeated call are not failed calls; the loop's are.
  const mixed = groupedIssues(
    [
      row("slow", "latency_outlier", 4),
      row("again", "repeat_invoke", 3),
      row("loop", "error_loop"),
    ],
    null,
    list(
      [{ id: "s-cost", group: "cost", calls: 500, withFix: true }],
      [
        { signalId: "slow", calls: 900 },
        { signalId: "again", calls: 400 },
        { signalId: "loop", calls: 12 },
      ],
    ),
  );
  assert.deepEqual(mixed.fixFirst, ["loop"]);
  // The loop has no fix of its own: it is prioritized, not fixed first.
  assert.equal(mixed.sentence, "1 issue causes all the failed calls: loop. Prioritize it.");
});

test("Fix first only for an issue with a fix of its own; the others are prioritized", () => {
  const ownFix = (key: string, kind: string) =>
    ({
      ...row(key, kind, 1),
      action: { kind: "fix", href: `/project/p/improvement/fixes?peek=${key}` },
    }) as unknown as IssueRow;
  const calls = list(
    [{ id: "s-fix", group: "errors", calls: 30, withFix: true }],
    [
      { signalId: "retry", calls: 40 },
      { signalId: "refused", calls: 30 },
    ],
  );

  // A row without a fix, one with a description update, and a session issue with its proven fix.
  const mixed = groupedIssues(
    [row("retry", "identical_retry", 1), { ...ownFix("refused", "error_loop") }],
    null,
    calls,
  );
  assert.deepEqual(mixed.fixFirst, ["retry", "refused", "s-fix"]);
  assert.deepEqual(mixed.withFix, ["refused", "s-fix"]);
  assert.equal(mixed.lead?.title, "Prioritize these 3 issues");
  assert.match(mixed.sentence ?? "", /\. Prioritize them\.$/);

  // Every one with a fix of its own: fix them first.
  const fixable = groupedIssues(
    [ownFix("retry", "identical_retry"), ownFix("refused", "error_loop")],
    null,
    calls,
  );
  assert.deepEqual(fixable.withFix, fixable.fixFirst);
  assert.equal(fixable.lead?.title, "Fix these 3 issues first");
  assert.match(fixable.sentence ?? "", /\. Fix them first\.$/);

  // A description update is a fix of its own too.
  const described = groupedIssues(
    [
      {
        ...row("retry", "identical_retry", 1),
        action: { kind: "description", href: "/q" },
      } as unknown as IssueRow,
    ],
    null,
    list([], [{ signalId: "retry", calls: 5 }]),
  );
  assert.deepEqual(described.withFix, ["retry"]);
  assert.equal(described.lead?.title, "Fix this issue first");

  // One without a fix: "Prioritize this issue".
  const alone = groupedIssues(
    [row("retry", "identical_retry", 1)],
    null,
    list([], [{ signalId: "retry", calls: 5 }]),
  );
  assert.deepEqual(alone.withFix, []);
  assert.equal(alone.lead?.title, "Prioritize this issue");
  assert.equal(alone.sentence, "1 issue causes all the failed calls: retry. Prioritize it.");
});

test("Tidying is last and closed, whatever its points; the rest keep most points first", () => {
  const grouped = groupedIssues(
    [
      row("chain", "sequence_chain", 9),
      row("unused", "unused_tool", 2),
      row("loop", "error_loop", 1),
      row("slow", "latency_outlier", 3),
    ],
    { pillars: [] },
    null,
  );
  assert.deepEqual(
    grouped.categories.map((category) => [category.level, category.quiet]),
    [
      ["latency", false],
      ["errors", false],
      ["tidying", true],
    ],
  );
  // The group of the first issue to fix leads, ahead of more points.
  const led = groupedIssues(
    [row("loop", "error_loop", 1), row("slow", "latency_outlier", 3)],
    { pillars: [] },
    list([], [{ signalId: "loop", calls: 5 }]),
  );
  assert.deepEqual(
    led.categories.map((category) => category.level),
    ["errors", "latency"],
  );
  const tidying = grouped.categories.at(-1)!;
  assert.equal(tidying.label, "Tidying");
  assert.deepEqual(
    tidying.rows.map((one) => one.key),
    ["chain", "unused"],
  );
});

test("a title names its tools; a folded chain is named by its first and last step", () => {
  const tools = (shown: string[][], more = 0, count: string | null = null) => ({
    shown,
    more,
    count,
  });
  assert.equal(
    shownTitle({ title: "Two tools always run together", tools: tools([["classify", "match"]]) }),
    "Two tools always run together · classify + match",
  );
  assert.equal(
    shownTitle({ title: "Retries after errors", tools: tools([["search"], ["lookup"]], 2) }),
    "Retries after errors · search, lookup and 2 more",
  );
  assert.equal(
    shownTitle({ title: "Tools nobody uses", tools: tools([], 0, "18 tools") }),
    "Tools nobody uses · 18 tools",
  );
  assert.equal(
    shownTitle({
      title: "3 chains inside search > wait > produce_image > wait_for_run",
      tools: tools([]),
    }),
    "3 chains from search to wait_for_run",
  );
  // A tool's MCP server is left out.
  assert.equal(
    shownTitle({
      title: "Two tools always run together",
      tools: tools([["mcp__board__open_task", "mcp__board__close_task"]]),
    }),
    "Two tools always run together · open_task + close_task",
  );
  // A task's own name stays as it is.
  assert.equal(
    shownTitle({ title: "3 chains inside Close out a release", tools: tools([]) }),
    "3 chains inside Close out a release",
  );
});

test("the sentence stops at the few that reach 80%", () => {
  const pareto = paretoOfCalls([
    { id: "a", calls: 60 },
    { id: "b", calls: 25 },
    { id: "c", calls: 10 },
    { id: "d", calls: 5 },
    { id: "e", calls: null },
  ]);
  assert.equal(
    groupedParetoSentence(
      pareto,
      new Map([
        ["a", "Retries after errors"],
        ["b", "Never works · send"],
      ]),
    ),
    "2 issues cause 85% of the failed calls: Retries after errors and Never works · send. Fix them first.",
  );
  // Without the names, it still counts them.
  assert.equal(
    groupedParetoSentence(pareto),
    "2 issues cause 85% of the failed calls. Fix them first.",
  );
});

test("the callout says what to do first in a few words, and names the issues by their kind", () => {
  const pareto = (ids: string[], share: number) => ({
    shares: new Map(ids.map((id) => [id, share / ids.length])),
    fixFirst: new Map(ids.map((id, rank) => [id, rank])),
    counted: ids.length,
    listed: ids.length,
    share,
  });
  const titles = new Map([
    ["a", "Retries after errors · send_to_owner, inbox_send_email"],
    ["b", "Tries what it may not do · send_update, inbox_send_email"],
    ["c", "Retries after errors · update_doc"],
  ]);
  assert.deepEqual(groupedParetoLead(pareto(["a", "b"], 1), titles), {
    title: "Fix these 2 issues first",
    detail: "They cause all the failed calls: Retries after errors and Tries what it may not do.",
  });
  assert.deepEqual(groupedParetoLead(pareto(["b"], 0.85), titles), {
    title: "Fix this issue first",
    detail: "It causes 85% of the failed calls: Tries what it may not do.",
  });
  // Two of one kind would read the same: their whole titles say which.
  assert.match(
    groupedParetoLead(pareto(["a", "c"], 1), titles)!.detail,
    /: Retries after errors · send_to_owner, inbox_send_email and Retries after errors · update_doc\.$/,
  );
  // One of them without a fix of its own: prioritize them.
  assert.equal(
    groupedParetoLead(pareto(["a", "b"], 1), titles, new Set(["a"]))!.title,
    "Prioritize these 2 issues",
  );
  assert.equal(
    groupedParetoLead(pareto(["a", "b"], 1), titles, new Set(["a", "b"]))!.title,
    "Fix these 2 issues first",
  );
  // A title not known: what they cause, without names.
  assert.equal(groupedParetoLead(pareto(["x"], 1))!.detail, "It causes all the failed calls.");
  assert.equal(groupedParetoLead(pareto([], 0)), null);
});

test("a marked row's badge says on hover how many issues cause how much, its own part, and what next", () => {
  const pareto = paretoOfCalls([
    { id: "a", calls: 61 },
    { id: "b", calls: 24 },
    { id: "c", calls: 15 },
  ]);
  assert.equal(
    firstNote(pareto, "a", false),
    "2 issues cause 85% of the failed calls; this one causes 61% of them. It has no fix yet: start from its turns.",
  );
  assert.equal(
    firstNote(pareto, "b", true),
    "2 issues cause 85% of the failed calls; this one causes 24% of them. Open its fix.",
  );
  // Not marked: no note.
  assert.equal(firstNote(pareto, "c", false), null);
  // One issue alone.
  const alone = paretoOfCalls([
    { id: "a", calls: 9 },
    { id: "b", calls: 1 },
  ]);
  assert.equal(
    firstNote(alone, "a", true),
    "This issue causes 90% of the failed calls. Open its fix.",
  );
  assert.equal(
    firstNote(paretoOfCalls([{ id: "a", calls: 3 }]), "a", false),
    "This issue causes all the failed calls. It has no fix yet: start from its turns.",
  );
  // groupedIssues gives each marked row its note, with or without its own fix.
  const grouped = groupedIssues(
    [row("retry", "identical_retry", 1)],
    null,
    list(
      [{ id: "s-fix", group: "errors", calls: 50, withFix: true }],
      [{ signalId: "retry", calls: 50 }],
    ),
  );
  assert.deepEqual(Object.keys(grouped.notes).sort(), ["retry", "s-fix"]);
  assert.match(grouped.notes.retry ?? "", /this one causes 50% of them\. It has no fix yet/);
  assert.match(grouped.notes["s-fix"] ?? "", /Open its fix\.$/);
});
