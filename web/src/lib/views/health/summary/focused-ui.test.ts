// First: lets node load the components' stylesheet imports, and gives the router contexts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { FocusedHealthView } from "@/components/console/health/focused/FocusedHealthView";
import { ScoreRing } from "@/components/console/health/v2/HealthScore";
import type { SummaryViewProps } from "@/components/console/health/v2/SummaryView";
import type { PillarReading } from "@/lib/readings/trace-signals/health-pillars";
import {
  HEALTH_SCORE_VERSION,
  healthScoreView,
  scoredIssues,
} from "@/lib/readings/trace-signals/health-score";
import { type HealthPageModel, windowOptionsForPlan } from "@/lib/readings/trace-signals/view";
import type { Fix } from "@/lib/views/fixes/types";
import { MOCK_HEALTH_MODEL, MOCK_NO_TELEMETRY } from "@/lib/views/health/mock-fixture";
import { pendingHealthModel } from "@/lib/views/health/page-model";
import { taskCompletionCard } from "@/lib/views/health/root-causes/completion-card";
import { render, visibleText } from "@/lib/views/tasks/test-support";
import { findDsViolations } from "../../../../../eslint-rules/ds-tokens.mjs";

/** Agent health: the score and its four categories, in every state. */

const PROJECT = "6b64f504-f84f-447a-afe4-fb84054735fb";
const PILLARS: PillarReading[] = [
  { pillar: "ended", good: 0.91, n: 400 },
  { pillar: "calls", good: 0.98, n: 400 },
];
const ISSUES = scoredIssues(
  MOCK_HEALTH_MODEL.signals.map((signal) => ({
    id: signal.id,
    kind: signal.kind,
    severity: signal.severity,
    totalTurns: signal.evidence.totalTurns,
  })),
);
const SCORE = healthScoreView(
  ISSUES,
  MOCK_HEALTH_MODEL.turns,
  [
    { version: HEALTH_SCORE_VERSION, value: 40 },
    { version: HEALTH_SCORE_VERSION, value: 38 },
  ],
  PILLARS,
);
const MODEL: HealthPageModel = { ...MOCK_HEALTH_MODEL, score: SCORE, evidenceTurnsPerSignal: 6 };
const COMBINE = {
  id: "craft:fx-2",
  aliases: ["issue:sig-chain-find-assign"],
  title: "Combine find_task and assign_task",
  status: "open",
  kind: "combine",
  source: "craft",
  subject: { tools: [], tasks: [], topics: [] },
} as unknown as Fix;
const REMOVED = [
  "Raise it next",
  "First try",
  "Turn shapes",
  "Self-corrections",
  "Tasks that need a look",
  "Call order",
  "Open issues",
];

function page(over: Partial<SummaryViewProps> = {}, search = ""): string {
  const props: SummaryViewProps = {
    projectId: PROJECT,
    projectName: "Site Copilot",
    model: MODEL,
    state: { kind: "ready" },
    windowOptions: windowOptionsForPlan(30),
    billingHref: null,
    tasks: null,
    fixes: { open: [COMBINE], applied: [] },
    reportHref: `/report/health/${PROJECT}?days=7&print=1`,
    imports: null,
    ...over,
  };
  return render(createElement(FocusedHealthView, props), {
    pathname: `/project/${PROJECT}/health`,
    search,
  });
}

/** Each category's section, in page order. */
function categories(html: string) {
  return html
    .split("<section ")
    .filter((part) => part.includes("data-health-category="))
    .map((part) => ({
      level: part.match(/data-health-category="(\w+)"/)?.[1],
      lost: Number(part.match(/data-health-category-lost="(\d+)"/)?.[1] ?? Number.NaN),
      expanded: part.match(/aria-expanded="(\w+)"/)?.[1] === "true",
      kinds: [...part.matchAll(/data-issue-kind="(\w+)"/g)].map((match) => match[1]),
      rates: [...part.matchAll(/data-health-rate="(\w+)"/g)].map((match) => match[1]),
      text: visibleText(`<section ${part}`),
      html: part,
    }));
}

function assertHouseStyle(html: string) {
  const text = visibleText(html);
  assert.doesNotMatch(text, /—/, "no em dash");
  for (const removed of REMOVED) assert.ok(!text.includes(removed), `no "${removed}"`);
  const violations = [...html.matchAll(/class="([^"]*)"/g)].flatMap((match) =>
    findDsViolations(match[1] ?? ""),
  );
  assert.deepEqual([...new Set(violations)], [], "semantic tokens only");
  assert.equal((html.match(/<h1\b/g) ?? []).length, 1, "one h1");
}

test("the score, its change and trend, then the four categories that add up to what is missing", () => {
  const html = page();
  assertHouseStyle(html);
  const text = visibleText(html);
  assert.match(html, /data-health-score-ring=""/);
  assert.match(text, new RegExp(`${SCORE.value}\\s*of 100`));
  assert.match(text, /since the last reading/);
  assert.match(html, /Health score over the last 3 readings/);
  assert.doesNotMatch(
    html,
    /data-health-score-lost|data-health-score-parts|data-ring-cell="target"/,
  );

  const shown = categories(html);
  assert.deepEqual(
    shown.map(({ level }) => level),
    ["breaks", "misleads", "wastes", "tidies"],
  );
  assert.equal(
    shown.reduce((sum, { lost }) => sum + lost, 0),
    100 - SCORE.value,
  );
  for (const category of shown) {
    assert.equal(
      category.expanded,
      category.lost > 0,
      `${category.level} opens when it loses points`,
    );
  }
  assert.deepEqual(shown.find(({ level }) => level === "breaks")?.rates, ["ended"]);
  assert.match(shown[0]?.text ?? "", /Runs end well\s*91%/);
  assert.deepEqual(shown.find(({ level }) => level === "wastes")?.rates, ["calls"]);
  const kinds = shown.flatMap((category) => category.kinds);
  assert.equal(kinds.length, 14, "every row, in one category");
  assert.match(html, /data-issue-action="fix"[^>]*>Fix</);
  assert.match(html, /data-issue-action="turns"[^>]*>See turns/);
  assert.match(html, /id="signal-sig-no-follow-search-projects"/);
});

test("each category is a labelled expandable section", () => {
  for (const { html } of categories(page())) {
    const label = html.match(/aria-labelledby="([^"]+)"/)?.[1];
    const button = html.match(/<button [^>]*>/)?.[0] ?? "";
    const body = button.match(/aria-controls="([^"]+)"/)?.[1];
    assert.ok(label && button.includes(`id="${label}"`), "the section is named by its button");
    assert.ok(body && html.includes(`id="${body}"`), "the button controls its body");
    assert.match(button, /aria-expanded="(true|false)"/);
  }
});

test("a healthy category is one quiet row with a check", () => {
  const score = healthScoreView([], 100);
  const html = page({ model: { ...MODEL, signals: [], tooEarly: [], score } });
  assertHouseStyle(html);
  for (const category of categories(html)) {
    assert.equal(category.expanded, false);
    assert.match(category.text, /Healthy/);
  }
  assert.equal((html.match(/lucide-circle-check/g) ?? []).length, 4);
});

test("a link to an issue opens its category", () => {
  const score = healthScoreView([], 100);
  const closed = page({ model: { ...MODEL, score } });
  assert.ok(categories(closed).every(({ expanded }) => !expanded));
  const opened = page({ model: { ...MODEL, score } }, "peek=issue:sig-magnet-create-task");
  assert.deepEqual(
    categories(opened).map(({ expanded }) => expanded),
    [false, false, true, false],
  );
});

test("an early reading: the ring beats, nothing claims a change, and more may come", () => {
  const html = page({
    model: {
      ...MODEL,
      earlyReading: true,
      earlyProgress: { read: 1_055, total: 5_315, percent: 19 },
    },
  });
  assertHouseStyle(html);
  assert.match(html, /data-calculating=""/);
  assert.match(html, /data-health-still-reading=""/);
  assert.doesNotMatch(visibleText(html), /since the last reading|first reading with a score/);
});

test("low confidence and inferred tools are said before the score", () => {
  const html = page({
    model: { ...MODEL, lowConfidence: { turns: 12 } } as HealthPageModel,
    inferredTools: true,
  });
  assertHouseStyle(html);
  assert.ok(html.indexOf("data-health-low-confidence") > 0);
  assert.ok(html.indexOf("data-health-low-confidence") < html.indexOf("data-health-score-ring"));
});

test("a plan's locked issues and the dismissed ones keep their lines", () => {
  const html = page({
    model: {
      ...MODEL,
      lockedCount: 3,
      dismissed: [{ id: "d-1", label: "slow_export" }],
    } as unknown as HealthPageModel,
    billingHref: "/org/acme/billing",
    lockedPlan: "Plus",
  });
  assert.match(visibleText(html), /3 more issues on Plus\.\s*See plans/);
  assert.match(visibleText(html), /Hidden as slow by design:\s*slow_export\s*Show again/);
});

test("without a score, what a plan hides is never called healthy", () => {
  const html = page({
    model: { ...MODEL, score: null, signals: [], tooEarly: [], lockedCount: 3 } as HealthPageModel,
  });
  assert.doesNotMatch(html, /data-health-score-ring/);
  for (const category of categories(html)) assert.match(category.text, /Nothing to show/);
});

test("with a score, what a plan hides is never called healthy or counted as none", () => {
  const hidden = (kind: "dead_tool" | "magnet", severity: number, totalTurns: number) =>
    scoredIssues([{ id: `locked-${kind}`, kind, severity, totalTurns }]);
  const locked = (issues: ReturnType<typeof scoredIssues>, pillars: PillarReading[] = []) => {
    const score = healthScoreView(issues, 200, [], pillars);
    const html = page({ model: { ...MODEL, signals: [], tooEarly: [], lockedCount: 1, score } });
    assertHouseStyle(html);
    for (const { text } of categories(html))
      assert.doesNotMatch(text, /Healthy|0 issues|No issues here/);
    assert.doesNotMatch(html, /lucide-circle-check/);
    return categories(html);
  };
  const tidying = locked(hidden("dead_tool", 1, 0)).find(({ level }) => level === "tidies");
  assert.ok(tidying && tidying.lost > 0);
  assert.match(tidying.text, /Issues not shown/);
  assert.match(tidying.text, /Nothing to list here/);
  const rates = locked(hidden("magnet", 0.5, 2), [{ pillar: "ended", good: 0.91, n: 400 }]);
  assert.match(rates.find(({ level }) => level === "wastes")?.text ?? "", /Nothing to show/);
});

test("points that only a measured rate costs say so, not 0 issues", () => {
  const score = healthScoreView([], 100, [], [{ pillar: "ended", good: 0.8, n: 100 }]);
  const html = page({ model: { ...MODEL, signals: [], tooEarly: [], score } });
  assertHouseStyle(html);
  const breaks = categories(html)[0];
  assert.equal(breaks?.lost, 12);
  assert.match(breaks?.text ?? "", /Measured rates/);
  assert.match(breaks?.text ?? "", /The points come from the rates above\./);
  assert.doesNotMatch(breaks?.text ?? "", /0 issues|No issues here in/);
});

test("a gap in the data: no score, the issues that stand, and how to close it", () => {
  const html = page({
    model: {
      ...MODEL,
      workflows: { items: [], chainOwners: {}, unserved: [], blocked: "mixed_runs" },
      setup: {
        version: 1,
        lanes: { sdk: true, otel: false },
        facts: [{ key: "sdk_turn_ids", status: "off", share: 0 }],
        warnings: ["mixed_runs"],
      },
    } as unknown as HealthPageModel,
  });
  assertHouseStyle(html);
  assert.doesNotMatch(html, /data-health-score-ring/);
  assert.equal(categories(html).length, 4);
  assert.match(html, /data-health-gap="mixed_runs"[^]*How to send turn ids/);
});

test("before a reading: today's states, and no section the page no longer has", () => {
  for (const [model, state] of [
    [MOCK_NO_TELEMETRY, null],
    [pendingHealthModel(7), null],
  ] as const) {
    const html = page({ model, state });
    assertHouseStyle(html);
    assert.match(html, /data-health-page-state="(?!ready)/);
    assert.equal(categories(html).length, 0);
  }
});

const StubShareDialog = () => createElement("div", { "data-share-dialog": "" });

test("shared: the edition's dialog stays in the header", () => {
  const html = page({
    share: {
      link: null,
      canManage: true,
      Dialog: StubShareDialog,
    },
  });
  assert.match(html, /data-share-dialog/);
});

test("a failed import shows above the score only when the page passes import issues", () => {
  const issue = {
    importId: "imp-1",
    source: "langfuse",
    status: "failed" as const,
    window: { since: "2026-10-21T10:00:00.000Z", until: "2026-11-20T10:00:00.000Z" },
    failure: "auth",
    claim:
      "The Langfuse import of Oct 21 to Nov 20, 2026 failed. Agent health is missing the runs of those days.",
    fix: "Run the import again from Agent health. The issue goes away when an import succeeds.",
  };
  const on = page({ importIssues: [issue] });
  assertHouseStyle(on);
  assert.match(on, /data-health-import-issue="failed"/);
  assert.match(visibleText(on), /The Langfuse import of Oct 21 to Nov 20, 2026 failed\./);
  for (const off of [page(), page({ importIssues: null })])
    assert.doesNotMatch(off, /data-health-import-issue/);
});

test("runs with no tool call: how many completed, then the failed and the slow steps", () => {
  const step = (label: string, failed: number, ownMs: number) => ({
    key: `step:${label}`,
    kind: "step" as const,
    label,
    calls: 55,
    failed,
    retries: 0,
    medianMs: ownMs,
    medianOwnMs: ownMs,
  });
  const completed = MOCK_HEALTH_MODEL.tiles[0]!;
  const model = (failed: ReturnType<typeof step>[]): HealthPageModel => ({
    ...MODEL,
    tiles: [{ ...completed, key: "completed", value: 0.96, sub: "53 of 55 runs completed." }],
    noToolCalls: {
      stepsWindowDays: 30,
      steps: {
        runs: 55,
        steps: 2,
        truncated: false,
        failed,
        slow: [step("price_order", 2, 2_000), step("load_order", 0, 400)],
      },
    },
  });
  const html = page({ model: model([step("price_order", 2, 2_000)]) });
  assertHouseStyle(html);
  const text = visibleText(html);
  assert.match(text, /96%\s*53 of 55 runs completed\./);
  assert.match(text, /Failed steps[^]*price_order[^]*2 of 55 calls[^]*4%/);
  assert.match(text, /Slowest steps, by their own time[^]*price_order[^]*2\s?s[^]*load_order/);
  assert.match(text, /Steps of 55 traces in the last 30 days\./);
  assert.match(html, /tasks\?view=steps/);
  assert.match(visibleText(page({ model: model([]) })), /No step inside these runs failed\./);
  assert.doesNotMatch(visibleText(page()), /Runs and their steps/, "not on a project with tools");
});

test("a reading of a small part of the runs gives no verdict and says when and how many it read", () => {
  const now = new Date("2026-12-11T09:00:00Z");
  const coverage = {
    readAt: "2026-12-11T02:00:00.000Z",
    windowDays: 90,
    runsRead: 55,
    runsInWindow: 30_000,
    low: true,
  };
  const perfect = { ...MODEL, signals: [], score: healthScoreView([], 55) };
  const low = page({ model: { ...perfect, coverage }, now });
  assertHouseStyle(low);
  const text = visibleText(low);
  assert.doesNotMatch(text, /great shape/);
  assert.match(low, /aria-label="Health score 100 of 100, Partial"/);
  assert.match(text, /This score covers a small part of your runs/);
  assert.match(
    text.replace(/\s+/g, " "),
    /The last reading \( ?7 h ago ?\) read 55 of the 30,000 runs in the last 90 days\./,
  );

  const covered = { ...coverage, runsRead: 30_000, low: false };
  assert.equal(
    page({ model: { ...perfect, coverage: covered }, now }),
    page({ model: perfect, now }),
    "a reading that covers its window looks as it did",
  );
});

test("the steps of a busy window count the same runs as a score of a small part of them", () => {
  const coverage = {
    readAt: "2026-12-11T02:00:00.000Z",
    windowDays: 90,
    runsRead: 55,
    runsInWindow: 30_000,
    low: true,
  };
  const steps = { runs: 12_503, steps: 2, truncated: true, failed: [], slow: [] };
  const text = (low: boolean) =>
    visibleText(
      page({
        model: {
          ...MODEL,
          coverage: { ...coverage, low },
          noToolCalls: { steps, stepsWindowDays: 3 },
        },
      }),
    );
  assert.match(text(true), /Steps of the newest 12,503 of the 30,000 runs in the last 90 days\./);
  assert.match(
    text(false),
    /Steps of 12,503 traces in the last 3 days\. Only the newest spans of this busy window were read\./,
  );
});

test("the score and what the window's tasks came to share one card", () => {
  const taskCompletion = taskCompletionCard(PROJECT, 7, [
    { result: "completed", tasks: 287 },
    { result: "completed_after_friction", tasks: 20 },
    { result: "not_completed", tasks: 22 },
  ]);
  const html = page({ taskCompletion });
  assertHouseStyle(html);
  const card = html.slice(html.indexOf('aria-label="Health score"'));
  const inCard = card.slice(0, card.indexOf("</section>"));
  assert.match(inCard, /data-health-score-ring=""/);
  assert.match(inCard, /data-health-task-completion="ready"/);
  assert.match(
    visibleText(inCard),
    /329 tasks this week[^]*See root causes[^]*Completed\s*287\s*87%[^]*Not completed\s*22\s*7%/,
  );
  assert.equal((html.match(/data-health-task-completion=/g) ?? []).length, 1, "shown once");
});

test("the hallucinations sit under the tasks on their own, with no box: the share, its change and its trend", () => {
  const taskCompletion = taskCompletionCard(PROJECT, 7, [{ result: "completed", tasks: 10 }]);
  const html = page({
    taskCompletion,
    hallucinationRate: {
      rate: 12 / 383,
      turnsAffected: 12,
      turns: 383,
      occurrences: 15,
      read: true,
      checked: true,
      byNameOnly: false,
      groups: [
        { group: "tool", occurrences: 0, checked: true },
        { group: "input", occurrences: 5, checked: true },
        { group: "answer", occurrences: 9, checked: true },
        { group: "completion", occurrences: 1, checked: true },
      ],
      trend: [0.042, 0.039, 0.044, 0.036, 0.038, 0.033, 0.031],
      previousRate: 0.039,
      href: `/project/${PROJECT}/health/hallucinations`,
    },
  });
  assertHouseStyle(html);
  const tasks = html.indexOf('data-health-task-completion="ready"');
  const rate = html.indexOf("data-health-hallucination-rate");
  assert.ok(tasks > 0 && rate > tasks, "under the tasks");
  const part = html.slice(rate, html.indexOf("data-health-hallucination-trend", rate) + 400);
  assert.doesNotMatch(part.slice(0, 200), /rounded-lg border/, "no box");
  assert.match(
    visibleText(part),
    /Turns with hallucinations this week[^]*See hallucinations[^]*3\.1%[^]*▼ 0\.8 pt vs the 7 days before/,
  );
  assert.match(
    html,
    /data-health-hallucination-change="down"[^>]*class="[^"]*text-success|class="[^"]*text-success[^"]*"[^>]*data-health-hallucination-change="down"/,
  );
  assert.match(html, /<svg[^>]*text-chart-3[^>]*data-health-hallucination-trend=""/);
  assert.match(html, /<polyline[^>]*stroke="currentColor"/);
  assert.match(
    html,
    /<polygon[^>]*fill="url\(#health-hallucination-trend-fade\)"/,
    "a fading area under the line",
  );
  assert.doesNotMatch(html, /data-health-hallucination-ring/, "no ring");
  assert.doesNotMatch(html, /had at least one/);
  assert.doesNotMatch(html, /data-health-hallucination-groups/);
});

test("the score card leads to the top fix and says what the top fixes reach, only from the reading", () => {
  const html = page();
  const card = html.slice(html.indexOf('aria-label="Health score"'));
  const inCard = card.slice(0, card.indexOf("</section>"));
  const target = SCORE.value + SCORE.topGain;
  assert.ok(SCORE.topGain >= 1, "the fixture wins points back");
  assert.match(
    visibleText(inCard),
    new RegExp(`Fix the top 3 issues to reach\\s*${target}\\s*\\.`),
  );
  // The button opens the first fix the list shows.
  const first = html.match(
    /data-issue-action="(?:fix|description)"[^>]*href="([^"]+)"|href="([^"]+)"[^>]*data-issue-action="(?:fix|description)"/,
  );
  const firstHref = first?.[1] ?? first?.[2];
  assert.ok(firstHref, "the list shows a fix");
  const button = inCard.match(/<a [^>]*data-health-top-fix=""[^>]*>/)?.[0] ?? "";
  assert.ok(button.includes(`href="${firstHref}"`), "the button opens the list's first fix");
  assert.match(visibleText(inCard), /Review the top fix/);

  // Without Fixes no row opens a fix, so no button; with no issue, no goal either.
  assert.doesNotMatch(page({ fixes: null }), /data-health-top-fix/);
  const clean = page({ model: { ...MODEL, signals: [], score: healthScoreView([], 400) } });
  assert.doesNotMatch(clean, /data-health-top-fix|data-health-goal/);
});

test("Agent health draws its score and header in the designer's type; the ring's default stays the body face", () => {
  const html = page();
  const ring = html.slice(html.indexOf("data-health-score-ring"));
  assert.match(ring, /class="numeral-lg leading-none text-fg" data-score-face="pixel">\d+</);
  assert.match(html, /<h1 class="[^"]*tracking-\[-0.01em\]">Agent health<\/h1>/);
  assert.match(html, /<p class="-mt-1 max-w-3xl pb-3 text-ui text-fg-subtle">What /);

  // The Overview widget and the public page draw the ring with its default: the number as before.
  const plain = render(
    createElement(ScoreRing, {
      value: 92,
      target: null,
      tone: "success",
      band: "Healthy",
      calculating: false,
    }),
    { pathname: "/" },
  );
  assert.match(
    plain,
    /<span class="text-5xl leading-none font-semibold tracking-tight text-fg tabular-nums">92<\/span>/,
  );
  assert.doesNotMatch(plain, /numeral-lg|data-score-face/);
});
