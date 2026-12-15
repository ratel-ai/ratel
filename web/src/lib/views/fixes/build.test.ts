import assert from "node:assert/strict";
import { test } from "node:test";
import { setEditionServiceName } from "@/lib/platform/app-config";
import { buildFixes, notReachingRuntime } from "./build";
import { filterFixes, findFix, fixesForSubject } from "./select";
import {
  CHAINED_SESSION_ISSUE,
  CRAFTS,
  craft,
  fixesInput,
  ISSUES,
  issue,
  measuredDrafts,
  NAMES,
  REWRITES,
} from "./test-fixtures";

/**
 * Owned (ADR-0004): the drafted changes are `DraftFixInput`s (what the tool crafter's seam
 * delivers), so the cases that read a draft's worth off the crafter's card are stated on the
 * fixture's own figures.
 */

/** Words the product never shows (DESIGN.md, The product's nouns). */
const FORBIDDEN = /workflow|tool craft|suggestion|proposal|signal|craft|bm25|—/i;

const model = buildFixes(fixesInput());
const byTitle = (title: string) => {
  const fix = model.open.find((f) => f.title === title);
  assert.ok(fix, `no open fix titled "${title}" in: ${model.open.map((f) => f.title).join(" | ")}`);
  return fix;
};

test("one list across every source, biggest measured effect first", () => {
  assert.deepEqual(
    model.open.map((fix) => fix.title),
    [
      // A measured effect on solid evidence first, by how often it applies.
      "Merge find_task and assign_task",
      "Rewrite lookup_order's searchable description",
    ],
  );
  assert.deepEqual(
    model.open.map((fix) => fix.source),
    ["craft", "rewrite"],
  );
});

test("a rewrite drafted twice is one fix, opened by either id", () => {
  const rewrite = byTitle("Rewrite lookup_order's searchable description");
  assert.equal(rewrite.id, "rewrite:mq-lookup");
  assert.ok(rewrite.aliases.includes("craft:c-rewrite"));
  assert.equal(findFix(model.open, "craft:c-rewrite")?.id, "rewrite:mq-lookup");
  assert.equal(
    model.open.filter(
      (fix) => fix.kind === "rewrite" && fix.subject.tools[0]?.id === "lookup_order",
    ).length,
    1,
  );
});

test("issues link to the fix that resolves them, by subject", () => {
  const rewrite = byTitle("Rewrite lookup_order's searchable description");
  assert.deepEqual(
    rewrite.issues.map((i) => i.id),
    ["i-magnet"],
  );
  // The why is the issue it resolves, with its numbers.
  assert.equal(rewrite.why, "lookup_order rides into 41% of lists and is picked in 1%.");
  assert.equal(rewrite.issues[0]?.href, "/project/p1/health#signal-i-magnet");
  assert.equal(byTitle("Merge find_task and assign_task").issues[0]?.id, "i-chain");
  assert.equal(findFix(model.open, "issue:i-chain")?.title, "Merge find_task and assign_task");
  // The schema fix drafted for flaky_api's retries is not offered: nothing proves it.
  assert.deepEqual(fixesForSubject(model.open, { issue: "i-loop" }), []);
});

test("an issue of Agent health raises no fix of its own: nothing in the traces shows its change working", () => {
  assert.equal(
    model.open.some((fix) => fix.source === "issue"),
    false,
  );
  for (const id of ["i-magnet-2", "i-nft", "i-dead", "i-padding", "i-retry", "i-slow"])
    assert.deepEqual(fixesForSubject(model.open, { issue: id }), [], id);
  // A drafted change that is not offered takes no issue either.
  assert.equal(findFix(model.open, "craft:c-retire"), null);
  assert.equal(findFix(model.open, "craft:c-tighten"), null);
});

test("a fix names the tools, tasks and topics it touches, with their links and colors", () => {
  const merge = byTitle("Merge find_task and assign_task");
  assert.deepEqual(
    merge.subject.tools.map((t) => t.href),
    [
      "/project/p1/catalogs/tools?highlight=find_task",
      "/project/p1/catalogs/tools?highlight=assign_task",
    ],
  );
  assert.deepEqual(merge.subject.tasks, [
    {
      id: "wf_assign",
      label: "Hand a task over",
      color: "chart-1",
      href: "/project/p1/health/tasks/wf_assign",
    },
  ]);
  assert.deepEqual(merge.subject.topics, [
    { id: "t_handover", label: "Handing work over", href: "/project/p1/intents?peek=t_handover" },
  ]);
  const rewrite = byTitle("Rewrite lookup_order's searchable description");
  assert.deepEqual(
    rewrite.subject.tasks.map((t) => [t.id, t.color]),
    [["wf_order", "chart-5"]],
  );
  assert.deepEqual(
    rewrite.subject.topics.map((t) => t.id),
    ["t_orders"],
  );
});

test("only the actions a source supports", () => {
  const rewrite = byTitle("Rewrite lookup_order's searchable description");
  assert.deepEqual(
    {
      apply: rewrite.actions.apply,
      dismiss: rewrite.actions.dismiss,
      revert: rewrite.actions.revert,
    },
    { apply: true, dismiss: true, revert: false },
  );
  assert.equal(rewrite.actions.catalogHref, "/project/p1/catalogs/tools?highlight=lookup_order");
  assert.equal(
    rewrite.actions.copy?.text,
    "Look up an order. Use for order status, tracking and where is my order.",
  );
  const merge = byTitle("Merge find_task and assign_task");
  assert.deepEqual(
    { apply: merge.actions.apply, dismiss: merge.actions.dismiss },
    { apply: false, dismiss: true },
    "a drafted change can be dismissed, not applied",
  );
  assert.equal(merge.actions.catalogHref, null);
  // A drafted change's prompt becomes instructions for a coding agent.
  assert.match(merge.actions.copy?.text ?? "", /## Problem/);
  assert.equal(merge.actions.copy?.label, "Copy instructions");
});

test("a description fix is updated on Quality › Descriptions: the rewrite open, else its tool", () => {
  assert.equal(
    byTitle("Rewrite lookup_order's searchable description").actions.descriptionHref,
    "/project/p1/quality/descriptions?peek=rewrite%3Amq-lookup",
  );
  // Every other group changes something else.
  for (const fix of model.open.filter((f) => f.group !== "descriptions"))
    assert.equal(fix.actions.descriptionHref, null, fix.id);
});

test("each fix knows what you do with it, and a short title that leaves the names to its pins", () => {
  assert.deepEqual(
    model.open.map((fix) => [fix.group, fix.short]),
    [
      ["tools", "Merge 2 tools into one"],
      ["descriptions", "Rewrite the searchable description"],
    ],
  );
  for (const fix of model.open) {
    for (const tool of fix.subject.tools)
      assert.ok(!fix.short.includes(tool.label), `${fix.id}: ${fix.short}`);
    assert.doesNotMatch(fix.short, FORBIDDEN, fix.id);
  }
});

test("a fix carries measured window savings and keeps missing metrics null", () => {
  const measured = buildFixes(fixesInput({ drafts: measuredDrafts() })).open.find(
    (fix) => fix.id === "craft:c-merge",
  )!;
  assert.deepEqual(measured.gain, {
    windowDays: 30,
    roundTrips: 40,
    calls: 40,
    tokens: 10_000,
    usd: 0.4,
    ms: 4_000,
  });
  assert.deepEqual(byTitle("Merge find_task and assign_task").gain, {
    windowDays: 30,
    roundTrips: 40,
    calls: 40,
    tokens: null,
    usd: null,
    ms: null,
  });
});

test("the effect lists only measured tokens, cost and waiting over the window", () => {
  const measured = buildFixes(fixesInput({ drafts: measuredDrafts() })).open.find(
    (fix) => fix.id === "craft:c-merge",
  )!;
  assert.deepEqual(measured.effect, {
    value: "−10k tokens · −$0.40 · −4 s waiting per month",
    figure: "−10k tokens · −$0.40 · −4 s waiting per month",
    unit: "",
    detail: null,
    tone: "good",
    basis: "runs",
    also: [],
  });
  // Nothing in the unpriced project measures tokens, cost or waiting: a replay of past searches
  // and an issue's own figure are not savings.
  for (const fix of model.open) assert.equal(fix.effect, null, fix.id);
  const tokensOnly = buildFixes(
    fixesInput({ drafts: measuredDrafts({ tokens: 4_000, usd: null, ms: null }) }),
  ).open.find((fix) => fix.id === "craft:c-merge")!;
  assert.equal(tokensOnly.effect?.value, "−4.0k tokens per month");
});

test("a measured fix states its default monthly period and carries its source window", () => {
  const built = buildFixes(fixesInput({ drafts: measuredDrafts({ windowDays: 10 }) }));
  const fix = built.open.find((candidate) => candidate.id === "craft:c-merge")!;
  assert.equal(fix.gain?.windowDays, 10);
  assert.equal(fix.effect?.value, "−30k tokens · −$1.20 · −12 s waiting per month");
});

test("a drafted change whose replay came out worse ranks last, whatever it measured", () => {
  const worse = (id: string, kind: "merge_tools" | "fold_prerequisite" | "compose_chain") =>
    craft(id, kind, ["notify", "lookup_order"], {
      gain: { windowDays: 30, roundTrips: 90, calls: 90, tokens: 50_000, usd: 2, ms: 9_000 },
      evidence: { strength: "strong", label: "Strong", detail: "Seen 90 times in this window" },
      measured: true,
      worse: true,
      score: 90,
    });
  // notify and lookup_order run back to back too: the proof a draft of the pair stands on.
  const chained = {
    ...CHAINED_SESSION_ISSUE,
    id: "00000000-0000-4000-9000-00000000c4a2",
    subjectKey: "notify",
    toolIds: ["notify", "lookup_order"],
  };
  const sessionIssues = [CHAINED_SESSION_ISSUE, chained];
  for (const kind of ["merge_tools", "fold_prerequisite", "compose_chain"] as const) {
    const built = buildFixes(
      fixesInput({ drafts: [...CRAFTS, worse("c-worse", kind)], sessionIssues }),
    );
    assert.equal(built.open.at(-1)?.id, "craft:c-worse", kind);
    assert.equal(built.open.at(-1)?.rank.tier, 4, kind);
    // The same draft with a replay that did not come out worse leads the list.
    const fine = buildFixes(
      fixesInput({
        drafts: [...CRAFTS, { ...worse("c-worse", kind), worse: false }],
        sessionIssues,
      }),
    );
    assert.equal(fine.open[0]?.id, "craft:c-worse", kind);
  }
});

test("evidence strength reads from how often the problem was seen", () => {
  assert.deepEqual(byTitle("Merge find_task and assign_task").evidence, {
    strength: "strong",
    label: "Strong",
    detail: "Seen 40 times in this window",
  });
  assert.deepEqual(byTitle("Rewrite lookup_order's searchable description").evidence, {
    strength: "solid",
    label: "Solid",
    detail: "Missed 12 searches · Seen it run",
  });
});

test("applied rewrites stay listed apart, ready to revert", () => {
  assert.deepEqual(
    model.applied.map((fix) => [fix.id, fix.status, fix.actions.revert, fix.actions.apply]),
    [["rewrite:mq-notify", "applied", true, false]],
  );
  assert.equal(model.applied[0]?.appliedAt, "2026-10-18T09:00:00.000Z");
});

test("the numbers over the list, summed only where it is honest", () => {
  const { savings, ...counts } = model.stats;
  assert.deepEqual(savings.total.absolute, { tokens: null, usd: null, ms: null });
  assert.deepEqual(counts, {
    open: 2,
    ready: 1,
    fromIssues: 2,
    issues: 3,
    tools: 3,
    roundTripsSaved: 40,
    evidence: { strong: 1, solid: 1, early: 0, none: 0 },
  });
  // Two fixes on the same tools save the same round trips once.
  const overlapping = buildFixes(
    fixesInput({
      drafts: [
        ...CRAFTS,
        craft("c-fold", "fold_prerequisite", ["find_task", "assign_task"], {
          gain: { windowDays: null, roundTrips: 25, calls: 25, tokens: null, usd: null, ms: 0 },
          measured: true,
          score: 25,
        }),
      ],
    }),
  );
  assert.equal(overlapping.stats.roundTripsSaved, 40);
  assert.equal(buildFixes(fixesInput({ drafts: [] })).stats.roundTripsSaved, null);
});

test("filters keep the URL's meaning: kind, task, tool, topic", () => {
  assert.deepEqual(
    filterFixes(model.open, { kind: "rewrite", task: null, tool: null, topic: null }).map(
      (f) => f.id,
    ),
    ["rewrite:mq-lookup"],
  );
  assert.deepEqual(
    filterFixes(model.open, { kind: null, task: "wf_assign", tool: null, topic: null }).map(
      (f) => f.id,
    ),
    ["craft:c-merge"],
  );
  assert.deepEqual(
    filterFixes(model.open, { kind: null, task: null, tool: "lookup_order", topic: null }).map(
      (f) => f.id,
    ),
    ["rewrite:mq-lookup"],
  );
  assert.deepEqual(
    filterFixes(model.open, { kind: null, task: null, tool: null, topic: "t_orders" }).map(
      (f) => f.id,
    ),
    ["rewrite:mq-lookup"],
  );
  assert.deepEqual(
    fixesForSubject(model.open, { task: "wf_order" }).map((f) => f.id),
    ["rewrite:mq-lookup"],
  );
});

test("a source that failed is named, and the rest still lists", () => {
  const partial = buildFixes(fixesInput({ drafts: [], failed: ["craft"] }));
  assert.deepEqual(partial.failed, ["craft"]);
  assert.ok(partial.open.some((fix) => fix.source === "rewrite"));
});

test("with rewrites off, a drafted rewrite stands on its own and nothing can be applied", () => {
  const off = buildFixes(fixesInput({ rewrites: null }));
  assert.equal(off.rewritesOn, false);
  const rewrite = off.open.find(
    (fix) => fix.title === "Rewrite lookup_order's searchable description",
  );
  assert.equal(rewrite?.source, "craft");
  assert.equal(rewrite?.actions.apply, false);
  assert.equal(off.applied.length, 0);
});

test("a dismissed rewrite also hides the rewrites of that tool raised before it", () => {
  const dismissed = buildFixes(
    fixesInput({
      rewrites: REWRITES.slice(1),
      dismissedRewrites: [{ toolId: "lookup_order", at: "2026-10-19T09:00:00.000Z" }],
    }),
  );
  assert.equal(
    dismissed.open.some(
      (fix) => fix.kind === "rewrite" && fix.subject.tools[0]?.id === "lookup_order",
    ),
    false,
  );
  // The issue keeps its place on Agent health; it just has no fix here any more.
  assert.equal(findFix(dismissed.open, "issue:i-magnet"), null);
  // A rewrite raised after the dismissal is new information, and shows.
  const later = buildFixes(
    fixesInput({
      rewrites: REWRITES.slice(1),
      dismissedRewrites: [{ toolId: "lookup_order", at: "2026-10-01T09:00:00.000Z" }],
    }),
  );
  assert.equal(
    later.open.some((fix) => fix.kind === "rewrite" && fix.subject.tools[0]?.id === "lookup_order"),
    true,
  );
});

test("an issue linked to its fix by the engine wins over matching by subject", () => {
  const linked = buildFixes(
    fixesInput({
      issues: [
        ...ISSUES,
        issue({
          id: "i-direct",
          kind: "long_turn",
          route: "show_turns",
          subjectKind: "project",
          toolIds: [],
          proposal: { kind: "tool_craft", id: "c-merge" },
        }),
      ],
    }),
  );
  assert.deepEqual(findFix(linked.open, "issue:i-direct")?.id, "craft:c-merge");
});

test("no engine words reach the copy", () => {
  for (const fix of [...model.open, ...model.applied]) {
    for (const text of [
      fix.title,
      fix.short,
      fix.why,
      fix.kindLabel,
      fix.evidence?.detail ?? "",
      fix.effect?.value ?? "",
      fix.effect?.detail ?? "",
    ]) {
      assert.doesNotMatch(text, FORBIDDEN, `${fix.id}: ${text}`);
    }
  }
});

test("combining a task's steps names the task when it has a name, else its tools", () => {
  const compose = craft("c-compose", "compose_chain", ["find_task", "assign_task"], {
    taskIds: ["wf_assign"],
  });
  const named = buildFixes(fixesInput({ drafts: [compose] }));
  assert.equal(
    findFix(named.open, "craft:c-compose")?.title,
    "Combine Hand a task over's steps into one tool",
  );
  const unnamed = buildFixes(
    fixesInput({
      drafts: [compose],
      tasks: [
        {
          id: "wf_assign",
          label: "find_task > assign_task",
          named: false,
          runs: 120,
          tools: ["find_task", "assign_task"],
        },
      ],
    }),
  );
  assert.equal(
    findFix(unnamed.open, "craft:c-compose")?.title,
    "Combine find_task and assign_task into one tool",
  );
  // The task still shows, with its color, among what the fix touches.
  assert.deepEqual(
    findFix(unnamed.open, "craft:c-compose")?.subject.tasks.map((task) => task.id),
    ["wf_assign"],
  );
});

/** A merge the crafter found in one intent's own two-tool pattern, as its filler would tell it. */
function intentMerge(id: string, tools: [string, string], topicId: string) {
  return craft(id, "merge_tools", tools, {
    intentId: topicId,
    why: "Called together in 36 of the intent's 54 turns.",
    detail: {
      source: "craft",
      craftKind: "merge_tools",
      plain: "Two tools that always run together become one.",
      why: ["Called together in 36 of the intent's 54 turns."],
      worth: [],
      worthCaption: null,
      replay: null,
      change: [],
      facts: [],
      sources: [],
      crafted: [],
    },
    evidence: { strength: "strong", label: "Strong", detail: "Seen 36 times in this window" },
    measured: true,
    score: 36,
  });
}

test("a merge found in one intent's pattern names that intent first, and says for which", () => {
  const built = buildFixes(
    fixesInput({
      drafts: [
        ...CRAFTS.filter((card) => card.id !== "c-merge"),
        intentMerge("c-intent", ["find_task", "assign_task"], "t_misc"),
      ],
    }),
  );
  const merge = built.open.find((fix) => fix.id === "craft:c-intent");
  assert.ok(merge);
  assert.equal(
    merge.title,
    "Merge find_task and assign_task",
    "the title stays the change; the intent is its own field",
  );
  assert.deepEqual(merge.intent, {
    id: "t_misc",
    label: "Small talk",
    href: "/project/p1/intents?peek=t_misc",
  });
  assert.deepEqual(
    merge.subject.topics.map((topic) => topic.id),
    ["t_misc", "t_handover"],
    "the intent it was found in, then the ones its tools serve",
  );
  assert.match(
    merge.detail.source === "craft" ? merge.detail.why[0]! : "",
    /of the intent's 54 turns/,
    "its own why counts the intent's turns; the issue it resolves still leads the row",
  );
  assert.equal(
    byTitle("Merge find_task and assign_task").intent,
    undefined,
    "a project-wide merge names no intent",
  );
  assert.equal(
    buildFixes(
      fixesInput({ drafts: [intentMerge("c-intent", ["find_task", "assign_task"], "t_gone")] }),
    ).open[0]!.intent,
    undefined,
    "an intent no longer read is not named",
  );
});

test("the same change drafted twice, project-wide and in an intent, is one fix that keeps the intent", () => {
  const built = buildFixes(
    fixesInput({
      drafts: [...CRAFTS, intentMerge("c-intent", ["assign_task", "find_task"], "t_misc")],
    }),
  );
  const merges = built.open.filter((fix) => fix.kind === "merge");
  assert.equal(merges.length, 1);
  assert.equal(merges[0]!.id, "craft:c-merge");
  assert.ok(merges[0]!.aliases.includes("craft:c-intent"), "the second draft opens the first");
  assert.equal(findFix(built.open, "craft:c-intent")?.id, "craft:c-merge");
  assert.equal(merges[0]!.intent?.id, "t_misc");
  assert.equal(merges[0]!.subject.topics[0]?.id, "t_misc");
});

test("the caveat beside Apply names the edition's overrides, and no product without one", (t) => {
  assert.equal(
    notReachingRuntime(),
    "Nothing has fetched this project's overrides recently, so an applied rewrite may not reach your agent yet.",
  );
  setEditionServiceName("Cloud");
  t.after(() => setEditionServiceName(undefined));
  assert.equal(
    notReachingRuntime(),
    "Nothing has fetched this project's Cloud overrides recently, so an applied rewrite may not reach your agent yet.",
  );
});

test("each fix says when it was found: proposed or drafted", () => {
  const built = buildFixes(
    fixesInput({ rewrites: [{ ...REWRITES[0]!, createdAt: "2026-10-05T00:00:00.000Z" }] }),
  );
  const all = [...built.open, ...built.applied];
  assert.equal(findFix(all, "rewrite:mq-lookup")?.foundAt, "2026-10-05T00:00:00.000Z");
  assert.equal(findFix(all, "craft:c-merge")?.foundAt, "2026-10-19T08:00:00.000Z");
  // A source that kept no time reads as unknown.
  assert.equal(findFix(model.open, "rewrite:mq-lookup")?.foundAt, null);
});
