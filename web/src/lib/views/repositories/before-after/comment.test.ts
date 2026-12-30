import assert from "node:assert/strict";
import { test } from "node:test";
import type { ComparedCase, CompareRefusal } from "@/lib/views/evals/domain/compare";
import { compareFigures, type FigureTrial } from "@/lib/views/evals/domain/run-figures";
import { type Check, type CheckSelection, notPreparedReason } from "./check";
import { type RunComparison, renderComment } from "./comment";

// Inline snapshots of the PR comment, one per state of a check.
const LINKS = { origin: "https://app.ratel.sh" };
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const COUNTS = { pass: 0, fail: 0, invalid: 0, open: 0 };

const SELECTION: CheckSelection = {
  from: "diff",
  mode: "some",
  reason: "1 eval of 2",
  change: {
    tools: ["refund_order"],
    prompts: [],
    global: [],
    unmapped: [],
    ignored: [],
    outside: [],
    classified: [],
  },
  evals: [
    {
      id: "e1",
      name: "Refunds",
      reasons: ["the change touches the tool refund_order"],
      rows: "all",
    },
  ],
  skipped: [{ id: "e2", name: "Greeting" }],
  untestedTools: ["issue_voucher"],
  traces: [],
  agents: [
    {
      name: "Support agent",
      folder: "agents/support",
      files: ["agents/support/agent.py"],
      prompts: [],
      tools: ["refund_order"],
      model: null,
    },
  ],
};

function check(over: Partial<Check> = {}): Check {
  return {
    id: "check-1",
    projectId: "p1",
    repositoryId: 4242,
    pullRequest: 12,
    headSha: HEAD,
    baseSha: BASE,
    state: "running",
    reason: null,
    selection: SELECTION,
    beforeVersionId: "v-base",
    afterVersionId: "v-head",
    runs: [
      { evalId: "e1", eval: "Refunds", before: "x-b", after: "x-a", reused: false, error: null },
    ],
    commentId: null,
    waitUntil: null,
    createdAt: new Date(0),
    ...over,
  };
}

function side(status: "pass" | "fail" | "invalid") {
  return { versionId: "cv", number: 1, status, counts: COUNTS };
}

function compared(name: string, before: "pass" | "fail", after: "pass" | "fail"): ComparedCase {
  const change = before === after ? "unchanged" : after === "fail" ? "regressed" : "improved";
  return { caseId: name, name, change, baseline: side(before), candidate: side(after) };
}

/** One trial of the compared case for each `[cost, milliseconds]`. */
function trials(...all: Array<[number | null, number | null]>): FigureTrial[] {
  return all.map(([costUsd, durationMs]) => ({
    caseVersionId: "cv",
    costUsd,
    durationMs,
    result: "pass",
    reason: null,
  }));
}
const COMPARED = [compared("refund once", "pass", "pass")];

const REGRESSED: RunComparison = {
  ok: true,
  verdict: "regressed",
  rule: "",
  cases: [compared("refund twice", "pass", "fail"), compared("refund once", "pass", "pass")],
  excluded: [],
  excludedMessage: null,
  figures: compareFigures(
    trials([0.03, 4_000], [0.034, 4_400]),
    trials([0.04, 3_800], [0.05, 4_000]),
    COMPARED,
  ),
};

const FIGURES =
  "<sub>Cost: the mean cost of one run of the agent, as the agent reports it. Time: the median time of one run.</sub>";
const FOOTER = "<sub>Ratel comments on PRs that change an agent · PR #12 · check `check-1`</sub>";
const NEXT =
  "🚢 **A merge is not a deploy.** Once a release or deploy runs this code, Ratel compares it with the previous version (errors, cost, quality) in [Agent health](https://app.ratel.sh/project/p1/health).";
/** The top of every comment of `SELECTION`: the agent it changes, what Ratel does next, the evals. */
const TOP = [
  "### Ratel · `aaaaaaa`",
  "",
  "🤖 **1 agent changed**",
  "- **Support agent** (`agents/support`): tool `refund_order`, code in `agent.py`",
  "",
  NEXT,
  "",
  "#### 🧪 Evals",
];
// Straight to the run page: an old address would need a redirect, and behind a proxy one can
// point at the container instead of the public origin.
const LINK = "https://app.ratel.sh/project/p1/evals/e1/runs/x-a?against=x-b";

test("waiting for the image names the commit and the selected evals", () => {
  assert.equal(
    renderComment(check({ state: "waiting_image", runs: [] }), {}, LINKS),
    [
      ...TOP,
      "",
      "⏳ Ratel waits for the image of `aaaaaaa`. It runs the evals when `ratel push --ci` sends that commit.",
      "",
      "| Eval | Why it runs |",
      "|---|---|",
      "| Refunds | the change touches the tool refund\\_order |",
      "",
      FOOTER,
    ].join("\n"),
  );
});

test("running links each eval to its comparison", () => {
  assert.equal(
    renderComment(check(), { e1: null }, LINKS),
    [
      ...TOP,
      "",
      "▶️ Ratel runs 1 eval on `bbbbbbb` (before) and `aaaaaaa` (after).",
      "",
      "| Eval | Before | After | Cost | Time | Why it runs |",
      "|---|---|---|---|---|---|",
      `| [Refunds](${LINK}) | … | … | … | … | the change touches the tool refund\\_order |`,
      "",
      FIGURES,
      "",
      FOOTER,
    ].join("\n"),
  );
});

test("done gives the verdict, the scores, the changed cases and the untested tools", () => {
  assert.equal(
    renderComment(check({ state: "done" }), { e1: REGRESSED }, LINKS),
    [
      ...TOP,
      "",
      "**Verdict: regressed** · 1 eval on this change, `bbbbbbb` → `aaaaaaa`",
      "",
      "| Eval | Before | After | Cost | Time | Why it runs |",
      "|---|---|---|---|---|---|",
      `| [Refunds](${LINK}) | 2/2 | 1/2 | $0.032 → $0.045 (+41%) | 4.2 s → 3.9 s (−7%) | the change touches the tool refund\\_order |`,
      "",
      FIGURES,
      "",
      "**Changed cases**",
      "",
      "| Eval | Case | Before | After |",
      "|---|---|---|---|",
      "| Refunds | refund twice | ✅ pass | ❌ fail |",
      "",
      "Untested tools: `issue_voucher`. The change touches them, and no eval uses them.",
      "",
      FOOTER,
    ].join("\n"),
  );
});

test("the cost cell counts the trials with no cost, and with no cost it says so", () => {
  const row = (before: FigureTrial[], after: FigureTrial[]) => {
    const e1 = { ...REGRESSED, figures: compareFigures(before, after, COMPARED) };
    const body = renderComment(check({ state: "done" }), { e1 }, LINKS);
    return body.split("\n").find((line) => line.startsWith("| [Refunds]"));
  };
  assert.match(
    row(trials([0.02, 1_000]), trials([0.04, 2_000], [null, 2_000])) ?? "",
    / \| \$0\.020 → \$0\.040 \(no cost: 1 of 2 runs after\) \| 1\.0 s → 2\.0 s \(\+100%\) \| /,
  );
  assert.match(
    row(trials([null, 1_000]), trials([null, 1_000])) ?? "",
    / \| no cost reported \| 1\.0 s → 1\.0 s \(0%\) \| /,
  );
});

test("an eval with variants shows no one cost or time, and points to its run page", () => {
  const e1: RunComparison = { ...REGRESSED, figures: { variants: 2 } };
  const body = renderComment(check({ state: "done" }), { e1 }, LINKS);
  assert.ok(body.includes(`| 2/2 | 1/2 | [2 variants](${LINK}) | [2 variants](${LINK}) | `), body);
  assert.match(
    body,
    /An eval with variants has no one cost or time: its run page shows each variant\./,
  );
  assert.doesNotMatch(renderComment(check(), { e1: REGRESSED }, LINKS), /variants/);
});

test("a check that named evals and ends with none says why", () => {
  const selection: CheckSelection = {
    ...SELECTION,
    agents: [],
    mode: "none",
    evals: [],
    evalsBefore: true,
  };
  const reason = "No eval runs: refund_order changed, and no eval uses it.";
  const body = renderComment(check({ state: "skipped", reason, selection, runs: [] }), {}, LINKS);
  assert.match(body, /#### 🧪 Evals\n\n⏭️ Skipped: No eval runs: refund\\_order changed/);
});

test("the cost and the time never change the verdict", () => {
  const e1: RunComparison = {
    ...REGRESSED,
    verdict: "unchanged",
    cases: COMPARED,
    figures: compareFigures(trials([0.01, 100]), trials([9, 90_000]), COMPARED),
  };
  const body = renderComment(check({ state: "done" }), { e1 }, LINKS);
  assert.match(body, /\*\*Verdict: unchanged\*\*/);
});

test("runs that did not start or do not compare show no figures", () => {
  const [run] = check().runs;
  const failed = check({ state: "done", runs: [{ ...run, after: null, error: "no sandbox" }] });
  assert.match(renderComment(failed, {}, LINKS), /\| Refunds \| — \| — \| — \| — \| not run: /);
  const refusal: CompareRefusal = {
    ok: false,
    reason: "scorers_differ",
    message: "",
    scorers: [],
  };
  const refused = renderComment(check({ state: "done" }), { e1: refusal }, LINKS);
  assert.match(refused, /\) \| — \| — \| — \| — \| the change/);
});

test("with an image and no changed agent, the comment has the evals and no part about agents", () => {
  const { agents: _, ...unknown } = SELECTION;
  for (const selection of [unknown, { ...SELECTION, agents: [] }]) {
    const body = renderComment(check({ selection }), { e1: null }, LINKS);
    assert.ok(body.startsWith("### Ratel · `aaaaaaa`\n\n#### 🧪 Evals\n\n▶️ Ratel runs 1 eval"));
    assert.doesNotMatch(body, /changed|Agent health/);
    assert.ok(
      body.endsWith(
        "<sub>Ratel comments on PRs that send an image with evals to run · PR #12 · check `check-1`</sub>",
      ),
    );
  }
});

test("done lists at most 10 changed cases", () => {
  const many: RunComparison = {
    ...REGRESSED,
    cases: Array.from({ length: 12 }, (_, i) => compared(`case ${i}`, "pass", "fail")),
  };
  const body = renderComment(check({ state: "done" }), { e1: many }, LINKS);
  assert.match(body, /\*\*Changed cases\*\* \(the first 10\)/);
  assert.equal(body.match(/❌ fail \|/g)?.length, 10);
});

test("a reason that is a whole sentence, as the selection writes it, gets no second period", () => {
  const body = renderComment(
    check({
      state: "skipped",
      reason: "No eval runs: cancel_order changed, and no eval uses it.",
      runs: [],
    }),
    {},
    LINKS,
  );
  assert.ok(
    body.includes("⏭️ Skipped: No eval runs: cancel\\_order changed, and no eval uses it.\n"),
  );
});

test("skipped, timed out and failed say why", () => {
  assert.equal(
    renderComment(
      check({ state: "skipped", reason: "the change touches nothing the agent runs", runs: [] }),
      {},
      LINKS,
    ),
    [...TOP, "", "⏭️ Skipped: the change touches nothing the agent runs.", "", FOOTER].join("\n"),
  );
  assert.equal(
    renderComment(check({ state: "timed_out", runs: [] }), {}, LINKS),
    [
      ...TOP,
      "",
      "⌛ No image of `aaaaaaa` arrived in 30 minutes. This is normal when your CI sends images only for some files. The evals start if one arrives while this is the newest commit.",
      "If your CI never runs `ratel push --ci`, [set it up](https://app.ratel.sh/project/p1/settings/repositories).",
      "",
      FOOTER,
    ].join("\n"),
  );
  assert.equal(
    renderComment(
      check({ state: "failed", reason: "no ready version of bbbbbbb or of main" }),
      {},
      LINKS,
    ),
    [
      ...TOP,
      "",
      "❌ Ratel could not run the before/after: no ready version of bbbbbbb or of main.",
      "",
      FOOTER,
    ].join("\n"),
  );
});

test("an image that Ratel did not prepare in time is not a missing image", () => {
  const reason = notPreparedReason("aaaaaaa");
  const body = renderComment(check({ state: "timed_out", reason, runs: [] }), {}, LINKS);
  assert.ok(
    body.includes("⌛ Ratel did not prepare the image of `aaaaaaa` in time. Push it again"),
  );
  assert.doesNotMatch(body, /No image|ratel push --ci/);
});

test("names from the customer cannot add Markdown, HTML or a mention", () => {
  const sneaky: RunComparison = {
    ...REGRESSED,
    cases: [compared("<img src=x> @octo | [x](https://evil)\nnext", "pass", "fail")],
  };
  const body = renderComment(check({ state: "done" }), { e1: sneaky }, LINKS);
  assert.ok(body.includes("&lt;img src=x&gt; @\u200bocto \\| \\[x\\](https:\u200b//evil) next"));
  assert.ok(!body.includes("<img"));
  assert.ok(!body.includes("@octo"));
});

test("entities, cross-references and newlines in names stay plain text", () => {
  const sneaky: RunComparison = {
    ...REGRESSED,
    cases: [compared("&commat;octo fixes acme/repo#1", "pass", "fail")],
  };
  const body = renderComment(
    check({
      state: "done",
      selection: { ...SELECTION, untestedTools: ["x\n\n@octo **bold**"] },
    }),
    { e1: sneaky },
    LINKS,
  );
  assert.ok(body.includes("&amp;commat;octo"));
  assert.ok(body.includes("acme/repo\\#​1"));
  assert.ok(body.includes("`x @​octo **bold**`"));
});

test("a name cut at 200 characters keeps no lone backslash, so the eval link stays a link", () => {
  const name = `${"a".repeat(199)}]tail`;
  const body = renderComment(
    check({
      runs: [{ evalId: "e1", eval: name, before: "x-b", after: "x-a", reused: false, error: null }],
    }),
    {},
    LINKS,
  );
  assert.ok(body.includes(`[${"a".repeat(199)}\\]](${LINK})`), body);
});

test("bare URLs, www addresses and GH-<n> references in names stay plain text", () => {
  const body = renderComment(
    check({ state: "failed", reason: "see https://evil.example and www.evil.example or GH-12" }),
    {},
    LINKS,
  );
  assert.ok(!body.includes("https://evil.example"), body);
  assert.ok(!body.includes("www.evil.example"), body);
  assert.ok(!body.includes("GH-12"), body);
  assert.ok(body.includes("https:​//evil.example"), body);
  assert.ok(body.includes("www​.evil.example"), body);
  assert.ok(body.includes("GH​-12"), body);
});

test("an agent with no evals gets its changes and what Ratel does next, and no evals section", () => {
  const noEvals: CheckSelection = {
    ...SELECTION,
    mode: "none",
    reason: "the change touches no eval",
    evals: [],
    untestedTools: [],
    agents: [
      {
        name: "Support agent",
        folder: "agents/support",
        files: [],
        prompts: ["system", "agents/support/prompts/greeting.txt"],
        tools: ["refund_order", "lookup_order"],
        model: { from: "claude-sonnet-4", to: "claude-opus-4" },
      },
      {
        name: "Root agent",
        folder: "",
        files: ["a.py", "b.py", "c.py", "d.py", "e.py"],
        prompts: [],
        tools: [],
        model: { from: "gpt-4o", to: null },
      },
    ],
  };
  assert.equal(
    renderComment(
      check({
        state: "skipped",
        reason: "the change touches no eval",
        selection: noEvals,
        runs: [],
      }),
      {},
      LINKS,
    ),
    [
      "### Ratel · `aaaaaaa`",
      "",
      "🤖 **2 agents changed**",
      "- **Support agent** (`agents/support`): prompts `system`, `prompts/greeting.txt`, tools `refund_order`, `lookup_order`, model `claude-sonnet-4` → `claude-opus-4`",
      "- **Root agent** (repo root): model line `gpt-4o`, code in `a.py`, `b.py` +3 more",
      "",
      NEXT,
      "",
      FOOTER,
    ].join("\n"),
  );
});

test("a comment with evals keeps the before/after section; one without has no evals text", () => {
  const withEvals = renderComment(check({ state: "done" }), { e1: REGRESSED }, LINKS);
  assert.match(withEvals, /#### 🧪 Evals/);
  assert.match(withEvals, /\*\*Verdict: regressed\*\*/);
  const without = renderComment(
    check({
      state: "skipped",
      reason: "No eval runs: refund_order changed, and no eval uses it.",
      selection: { ...SELECTION, mode: "none", evals: [], untestedTools: ["refund_order"] },
      runs: [],
    }),
    {},
    LINKS,
  );
  assert.doesNotMatch(without, /[Ee]val/);
  assert.doesNotMatch(without, /Skipped/);
  assert.doesNotMatch(without, /Untested/);
  assert.match(without, /Support agent/);
});

test("an agent name cannot add Markdown or a mention", () => {
  const [agent] = SELECTION.agents ?? [];
  const body = renderComment(
    check({
      selection: {
        ...SELECTION,
        agents: [{ ...agent, name: "**@octo** <b>", folder: "a`b", files: [] }],
      },
    }),
    { e1: null },
    LINKS,
  );
  assert.ok(body.includes("- **\\*\\*@​octo\\*\\* &lt;b&gt;** (`a'b`)"), body);
});
