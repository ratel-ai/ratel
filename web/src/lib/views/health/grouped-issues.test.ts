import assert from "node:assert/strict";
import test from "node:test";
import { groupedIssues, groupedParetoSentence } from "./grouped-issues";
import type { IssueRow } from "./issue-rows";
import type { IssueFixLink } from "./session-issues/fix-links";
import type { OneIssueListModel } from "./session-issues/one-list";
import { paretoOfCalls } from "./session-issues/one-list";

/**
 * Agent health's Issues under Ratel's groups (`healthOneIssueList`): today's rows, each once,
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
    ["repeated_work", "chain"],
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

test("the sentence names the few behind most failed calls; with no calls, the points the score loses", () => {
  const byCalls = groupedIssues(
    [row("loop", "error_loop", 1)],
    null,
    list(
      [{ id: "s-fix", group: "outages", calls: 90, withFix: true }],
      [{ signalId: "loop", calls: 10 }],
    ),
  );
  assert.equal(byCalls.unit, "calls");
  // 90 of the 100 failed calls are the session issue's: it alone passes 80%.
  assert.equal(byCalls.sentence, "1 issue causes 90% of the failed calls. Fix it first.");

  const byPoints = groupedIssues(
    [row("a", "sequence_chain", 3), row("b", "sequence_chain", 1)],
    null,
    null,
  );
  assert.equal(byPoints.unit, "points");
  assert.equal(
    byPoints.sentence,
    // 3 of 4 points is short of 80%, so both are named.
    "2 issues cause all the points your Health score loses. Fix them first.",
  );

  assert.equal(groupedIssues([row("a", "sequence_chain")], null, null).sentence, null);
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
    groupedParetoSentence(pareto, "calls"),
    "2 issues cause 85% of the failed calls. Fix them first.",
  );
});
