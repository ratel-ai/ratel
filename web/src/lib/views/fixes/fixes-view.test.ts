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
import { FixesPage } from "@/components/console/fixes/FixesPage";
import { FixesSkeleton } from "@/components/console/fixes/FixesSkeleton";
import { buildFixes } from "@/lib/views/fixes/build";
import { findFix, fixStats } from "@/lib/views/fixes/select";
import { measureFix } from "@/lib/views/fixes/session-effect";
import { shippedByFix, shippedFor } from "@/lib/views/fixes/shipped";
import { fixesInput, measuredDrafts, NOW } from "@/lib/views/fixes/test-fixtures";
import type { FixesModel } from "@/lib/views/fixes/types";

const ROUTER = {
  back() {},
  forward() {},
  prefetch() {},
  push() {},
  replace() {},
  refresh() {},
  hmrRefresh() {},
} as unknown as AppRouterInstance;

const PATH = "/project/p1/improvement/fixes";

function render(node: ReactElement, search = ""): string {
  return renderToStaticMarkup(
    createElement(
      AppRouterContext.Provider,
      { value: ROUTER },
      createElement(
        PathnameContext.Provider,
        { value: PATH },
        createElement(SearchParamsContext.Provider, { value: new URLSearchParams(search) }, node),
      ),
    ),
  );
}

/** The words a reader sees: markup and inline styles stripped, so class names never count as copy. */
function visibleText(html: string): string {
  return html
    .replace(/<style>[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

const model = buildFixes(fixesInput());
const page = (over: Partial<FixesModel> = {}, search = "") =>
  render(
    createElement(FixesPage, {
      projectId: "p1",
      model: { ...model, ...over },
      now: NOW.toISOString(),
    }),
    search,
  );

/** Words the product never shows (DESIGN.md, The product's nouns). */
const FORBIDDEN = /workflow|tool craft|suggestion|proposal|signal|craft|jev|bm25|topic|\u2014/i;

/** The fixtures with one drafted change measured, so both tables show. */
const measured = buildFixes(fixesInput({ drafts: measuredDrafts({ ms: 20_000 }) }));

/** One table's markup, from its mark to the next table's, or to the savings. */
function table(html: string, group: "tested" | "untested" | "applied"): string {
  const mark = group === "applied" ? 'id="fixes-applied"' : `data-fix-tested="${group}"`;
  const start = html.indexOf(mark);
  assert.ok(start >= 0, `no ${group} table`);
  const next = group === "applied" ? -1 : html.indexOf("data-fix-tested=", start + 1);
  const savings = html.indexOf('aria-labelledby="fix-savings-heading"', start);
  return html.slice(start, next < 0 ? (savings < 0 ? undefined : savings) : next);
}

/** The body rows of a table's markup. */
function rows(html: string): string[] {
  const body = html.slice(html.indexOf("<tbody>"), html.indexOf("</tbody>"));
  return body.split("<tr").slice(1);
}

test("one h1 without crumbs, one sentence, the count, the tables, then the savings", () => {
  const html = page();
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.match(html, /<h1[^>]*>Fixes<\/h1>/);
  // Fixes is a top entry of the rail: nothing above it.
  assert.doesNotMatch(html, /href="\/project\/p1\/improvement"/);
  assert.match(html, /Changes that would make your agent find and finish more\./);
  const text = visibleText(html);
  assert.doesNotMatch(text, /Open fixes|Strong evidence|Issues they resolve/);
  assert.doesNotMatch(html, /aria-label="Evidence:/);
  assert.match(text, /8 fixes to review/);
  assert.doesNotMatch(text, /Model calls saved/);
  // The list decides, so the savings follow it, quieter.
  assert.ok(
    html.indexOf("data-fix-tested=") < html.indexOf('aria-labelledby="fix-savings-heading"'),
  );
  assert.match(
    html,
    /<h2 id="fix-savings-heading" class="[^"]*text-fg-muted[^"]*">Potential savings/,
  );
});

test("tested fixes sit above untested ones, each table titled and counted", () => {
  const html = page(measured);
  const text = visibleText(html);
  assert.match(text, /Tested on your past runs 1 /);
  assert.match(text, /Not tested yet 7 /);
  assert.match(html, /<caption class="sr-only">Tested on your past runs<\/caption>/);
  assert.match(html, /<caption class="sr-only">Not tested yet<\/caption>/);
  assert.ok(html.indexOf('data-fix-tested="tested"') < html.indexOf('data-fix-tested="untested"'));
  // Each column once: a tested table reads its effect, an untested one leaves it out.
  const headers = (group: "tested" | "untested") =>
    [...table(html, group).matchAll(/<th[^>]*>(.*?)<\/th>/g)].map(([, cell]) =>
      visibleText(cell).trim(),
    );
  assert.deepEqual(headers("tested"), [
    "Fix",
    "Problem",
    "Problem size",
    "Measured effect",
    "Evidence",
  ]);
  assert.deepEqual(headers("untested"), ["Fix", "Problem", "Problem size", "Evidence"]);
  // Nothing measured: one table, the untested one.
  assert.doesNotMatch(page(), /data-fix-tested="tested"/);
});

test("a row: the kind's mark, the full title with its tool names in mono, the problem, evidence in color", () => {
  const html = page();
  const untested = rows(table(html, "untested"));
  const merge = untested.find((row) => row.includes('data-fix-kind="merge"'))!;
  assert.match(merge, /<code[^>]*>find_task<\/code>/);
  assert.match(merge, /<code[^>]*>assign_task<\/code>/);
  assert.match(visibleText(merge), /Merge find_task and assign_task Hand a task over/);
  // The problem in Agent health's words, and its figure in its own column.
  assert.match(visibleText(merge), /Two tools always run together 50%/);
  assert.match(merge, /class="[^"]*text-success[^"]*"[^>]*data-evidence="strong"/);
  const tighten = untested.find((row) => row.includes('data-fix-kind="schema"'))!;
  assert.match(tighten, /class="[^"]*text-fg-subtle[^"]*"[^>]*data-evidence="early"/);
  const retry = untested.find((row) => row.includes('data-fix-kind="fail-clearly"'))!;
  assert.match(retry, /class="[^"]*text-info[^"]*"[^>]*data-evidence="solid"/);
  // The task wears its color.
  assert.match(retry, /class="size-2 shrink-0 rounded-\[2px\] bg-chart-3"/);
  // An untested table has no effect column; a tested one says the measured effect.
  assert.doesNotMatch(table(html, "untested"), /Measured effect/);
  assert.match(visibleText(table(page(measured), "tested")), /Measured effect/);
});

test("a row opens the Panel, where the actions are: no action in the tables", () => {
  const html = page();
  for (const row of rows(table(html, "untested"))) {
    assert.doesNotMatch(row, />Copy prompt<|>Update description<|>Dismiss</);
  }
  // Apply lives on Quality, not here.
  assert.doesNotMatch(html, /Apply rewrite|>Revert</);
});

test("applied rewrites are counted beside the count, a link to Quality", () => {
  assert.match(page(), /<a[^>]*href="\/project\/p1\/quality\/descriptions"[^>]*>1 applied/);
});

test("filters from the URL: kind as a menu, tool and intent as chips", () => {
  const rewrites = page({}, "?kind=rewrite");
  assert.match(visibleText(rewrites), /2 of 8 fixes to review/);
  assert.equal(rows(table(rewrites, "untested")).length, 2);
  const measuredRewrites = page(measured, "?kind=rewrite");
  assert.doesNotMatch(
    measuredRewrites,
    /data-fix-tested="tested"/,
    "a table with no match is left out",
  );
  const tool = page({}, "?tool=lookup_order");
  assert.match(visibleText(tool), /Tool lookup_order/);
  assert.match(tool, /aria-label="Remove Tool filter"/);
  const intent = page({}, "?topic=t_orders");
  assert.match(visibleText(intent), /Intent Order status/);
  assert.match(intent, /aria-label="Remove Intent filter"/);
  const nothing = visibleText(page({}, "?topic=nowhere"));
  assert.match(nothing, /No fixes match Clear the filters to see every fix\. Clear filters/);
});

test("a release menu beside kind and task keeps the fixes found after or before it", () => {
  const releases = [
    { release: "0.9.0", firstSeenAt: "2026-10-01T00:00:00.000Z" },
    { release: "0.6.2+mac.1.0.0", firstSeenAt: "2026-10-15T00:00:00.000Z" },
  ];
  const withReleases = (search: string) =>
    render(
      createElement(FixesPage, { projectId: "p1", model, now: NOW.toISOString(), releases }),
      search,
    );
  const all = withReleases("");
  assert.match(all, /aria-label="Release"/);
  assert.match(visibleText(all), /All releases/);
  // The drafted changes were found on 19 October, the issues first seen on 10 October.
  const count = (side: "after" | "before") =>
    model.open.filter((fix) =>
      side === "after"
        ? fix.foundAt !== null && fix.foundAt >= "2026-10-15"
        : fix.foundAt !== null && fix.foundAt < "2026-10-15",
    ).length;
  assert.ok(count("after") > 0 && count("before") > 0);
  assert.match(
    visibleText(withReleases("?release=after%3A0.6.2%2Bmac.1.0.0")),
    new RegExp(`${count("after")} of 8 fixes to review`),
  );
  assert.match(
    visibleText(withReleases("?release=before%3A0.6.2%2Bmac.1.0.0")),
    new RegExp(`${count("before")} of 8 fixes to review`),
  );
  // Without a release (no linked repository, or the flag off), no menu at all.
  assert.doesNotMatch(page(), /aria-label="Release"/);
});

test("with nothing to fix, the empty state says what fills it", () => {
  const empty = page({
    open: [],
    applied: [],
    stats: {
      open: 0,
      ready: 0,
      fromIssues: 0,
      issues: 0,
      tools: 0,
      roundTripsSaved: null,
      savings: fixStats([]).savings,
      evidence: { strong: 0, solid: 0, early: 0, none: 0 },
    },
  });
  const text = visibleText(empty);
  assert.match(text, /No fixes yet/);
  assert.match(text, /Fixes appear when Agent health finds an issue with a clear change/);
  assert.match(empty, /<a[^>]*href="\/project\/p1\/health"[^>]*>Open Agent health<\/a>/);
  assert.match(empty, /href="\/project\/p1\/quality"[^>]*>Analyse searches on Quality/);
  assert.doesNotMatch(empty, /Open fixes/, "no row of zeros above an empty state");
});

test("a source that failed is named above the rest", () => {
  const html = page({ failed: ["craft", "issue"] });
  assert.match(html, /role="note"/);
  assert.match(
    visibleText(html),
    /Some fixes couldn't be loaded The changes drafted from your tasks and issues from Agent health didn't load/,
  );
});

test("the panel marks unknown savings and keeps the current issue figure as context", () => {
  const fix = findFix(model.open, "craft:c-merge")!;
  const html = render(
    createElement(FixDetail, { fix, actions: createElement("span", { "data-testid": "actions" }) }),
  );
  const text = visibleText(html);
  assert.match(text, /^ ?Merge tools Not measured 50% of turns Today, before the fix Problem /);
  assert.match(text, /Proof Strong Seen 40 times in this window Not tested on your past runs yet/);
  assert.match(html, /data-testid="actions"/);
  // The pins open where each thing lives, behind Details.
  assert.match(text, /Details Where it came from, what it touches, how it adds up/);
  assert.match(html, /href="\/project\/p1\/catalogs\/tools\?highlight=find_task"/);
  assert.match(html, /href="\/project\/p1\/health\/tasks\/wf_assign"/);
  assert.match(html, /href="\/project\/p1\/intents\?peek=t_handover"/);
  // The drawing of the change stays for drafted kinds; the tools today wait behind Details.
  assert.match(html, /data-kind-motion="merge_tools"/);
  assert.match(text, /Details [\s\S]*Tools today find_task/);
});

test("the panel tells a rewrite with its problem, its proof, its before and after", () => {
  const fix = findFix(model.open, "rewrite:mq-lookup")!;
  const html = render(
    createElement(FixDetail, { fix, actions: createElement("span", { "data-testid": "actions" }) }),
  );
  const text = visibleText(html);
  assert.match(text, /41% of lists Today, before the fix/);
  assert.match(text, /Proof Solid Missed 12 searches · Seen it run/);
  assert.match(
    text,
    /The change Now Look up an order\. After the rewrite Look up an order\. Use for order status, tracking and where is my order\./,
  );
  assert.match(html, /<ins[^>]*>Use for order status, tracking and where is my order\.<\/ins>/);
  // Each issue a compact row: its title, its sentence on one quiet line, and the number Agent health shows.
  assert.match(
    text,
    /Problem Wrong tool keeps showing up lookup_order rides into 41% of lists and is picked in 1%\. 41% of lists Open in Agent health/,
  );
  assert.match(html, /href="\/project\/p1\/health#signal-i-magnet"/);
  assert.equal(
    fix.actions.descriptionHref,
    "/project/p1/quality/descriptions?peek=rewrite%3Amq-lookup",
  );
});

test("the panel tells a drafted change: what it is worth, why, the change", () => {
  const fix = findFix(model.open, "craft:c-tighten")!;
  const text = visibleText(
    render(createElement(FixDetail, { fix, actions: createElement("span") })),
  );
  assert.match(text, /50% of turns Today, before the fix/);
  assert.match(text, /Proof Early Seen 6 times in this window/);
  assert.match(text, /The agent's first call to this tool often fails and the retry works/);
  assert.match(
    text,
    /The change [\s\S]*Compare flaky_api's validator with its published input schema/,
  );
  assert.match(text, /Details [\s\S]*Tools today flaky_api/);
});

test("the panel tells an issue's own fix: the issues it resolves as rows, and the change", () => {
  const fix = findFix(model.open, "issue:i-magnet-2")!;
  const html = render(createElement(FixDetail, { fix, actions: createElement("span") }));
  const text = visibleText(html);
  // Not measured: what the issue costs today leads, said as today.
  assert.match(text, /50% of turns Today, before the fix/);
  assert.match(text, /Proof Strong 10 of 20 turns/);
  assert.match(html, /data-today-figure=""/);
  assert.match(
    text,
    /Problem Wrong tool keeps showing up assign_task rides into 30% of lists and is never picked\. 50% of turns/,
  );
  assert.match(text, /The change Change something\./);
  assert.equal(
    html.match(/href="\/project\/p1\/health#signal-/g)?.length,
    2,
    "each issue opens on Agent health",
  );
});

test("no engine words on the page, and no person's words inside an attribute", () => {
  const html = page();
  assert.doesNotMatch(visibleText(html), FORBIDDEN);
  for (const fix of model.open) {
    const panel = render(createElement(FixDetail, { fix, actions: createElement("span") }));
    const attributes = [
      ...panel.matchAll(/\s(?:title|aria-label|alt|placeholder|data-[\w-]+)="([^"]*)"/g),
    ].map((match) => match[1]);
    for (const value of attributes)
      assert.doesNotMatch(
        value!,
        /where is my order|Order status|Hand a task over/,
        `${fix.id}: ${value}`,
      );
    assert.doesNotMatch(visibleText(panel), FORBIDDEN, fix.id);
  }
  const pageAttributes = [
    ...html.matchAll(/\s(?:title|aria-label|alt|placeholder|data-[\w-]+)="([^"]*)"/g),
  ].map((match) => match[1]);
  for (const value of pageAttributes)
    assert.doesNotMatch(
      value!,
      /where is my order|Order status|Hand a task over|Check an order/,
      value,
    );
});

test("the skeleton holds the page's shape while it loads", () => {
  const html = renderToStaticMarkup(createElement(FixesSkeleton));
  assert.match(html, /role="status" aria-busy="true"/);
  assert.match(html, /Loading fixes…/);
});

test("while nothing fetches the overrides, the descriptions say a rewrite may not reach the agent", () => {
  assert.match(
    page({ overridesAdopted: null }),
    /data-caveat="runtime"[\s\S]*May not reach your agent yet/,
  );
  assert.doesNotMatch(
    page(),
    /data-caveat="runtime"/,
    "a recent fetch is the one state that removes it",
  );
});

test("an applied rewrite reads before and now, and opens on Quality", () => {
  const fix = model.applied[0]!;
  const text = visibleText(
    render(createElement(FixDetail, { fix, actions: createElement("span") })),
  );
  assert.match(text, /The change Before .* Now, applied /);
  assert.equal(
    fix.actions.descriptionHref,
    "/project/p1/quality/descriptions?peek=rewrite%3Amq-notify",
  );
});

test("a fix that resolves many issues lists the worst three and links to the rest", () => {
  const fix = findFix(model.open, "rewrite:mq-lookup")!;
  const many = {
    ...fix,
    issues: ["a", "b", "c", "d", "e"].map((id) => ({
      id,
      kind: "magnet",
      title: `Issue ${id}`,
      claim: `Claim ${id}.`,
      cost: "",
      figure: null,
      href: `/project/p1/health#signal-${id}`,
    })),
  };
  const text = visibleText(
    render(createElement(FixDetail, { fix: many, actions: createElement("span") })),
  );
  assert.match(text, /Problem Issue a/);
  assert.match(text, /Issue c/);
  assert.doesNotMatch(text, /Issue d/);
  assert.match(text, /And 2 more issues in Agent health/);
});

test("a shipped fix reads Shipped with its version in the panel, linking to Ship (RC-72)", () => {
  const SHIPMENT = "d4ae8432-6b26-49a9-abe4-a913e8c6262e";
  const shipped = shippedByFix("p1", [
    {
      id: "11111111-1111-4111-8111-111111111111",
      fixId: "craft:c-merge",
      version: "v2.4.0",
      shippedAt: new Date("2026-10-30T09:00:00.000Z"),
    },
    {
      id: SHIPMENT,
      fixId: "craft:c-merge",
      version: "v2.5.0",
      shippedAt: new Date("2026-10-31T11:00:00.000Z"),
    },
  ]);
  assert.deepEqual(shipped["craft:c-merge"], {
    shipmentId: SHIPMENT,
    version: "v2.5.0",
    shippedAt: "2026-10-31T11:00:00.000Z",
    href: `/project/p1/ship?peek=${SHIPMENT}`,
  });

  const fix = findFix(model.open, "craft:c-merge")!;
  const panel = render(
    createElement(FixDetail, {
      fix,
      actions: createElement("span"),
      shipped: shippedFor(shipped, fix),
    }),
  );
  assert.match(
    visibleText(panel),
    /Proof [\s\S]*Shipped in v2\.5\.0 Oct 31, 2026, 11:00:00 UTC Open on Ship/,
  );
  assert.match(panel, new RegExp(`href="/project/p1/ship\\?peek=${SHIPMENT}"`));
  assert.doesNotMatch(
    render(createElement(FixDetail, { fix, actions: createElement("span") })),
    /data-fix-shipped/,
  );

  // Recorded under an id later merged into the fix, it still reads shipped.
  assert.equal(
    shippedFor(shipped, { id: "craft:other", aliases: ["craft:c-merge"] })?.version,
    "v2.5.0",
  );
  assert.equal(shippedFor(null, fix), null);
});

test("measured savings use the same plain text in the row and Panel", () => {
  const fix = findFix(measured.open, "craft:c-merge")!;
  assert.equal(fix.effect?.value, "−10k tokens · −$0.40 · −20 s waiting per month");
  const row = rows(table(page(measured), "tested"))[0]!;
  const panel = render(createElement(FixDetail, { fix, actions: createElement("span") }));
  for (const html of [row, panel]) {
    assert.match(visibleText(html), /−10k tokens · −\$0.40 · −20 s waiting/);
    assert.doesNotMatch(
      html,
      /data-effect-reading|lucide-arrow-down-right|lucide-timer|lucide-dollar-sign/,
    );
    assert.doesNotMatch(visibleText(html), /\d+ (?:→ \d+ )?calls|round-trips total/);
  }
});

test("the summary renders supplied totals and task shares with task links", () => {
  const task = model.open.find((fix) => fix.id === "craft:c-merge")!.subject.tasks[0]!;
  const savings = {
    total: {
      windowDays: 30,
      absolute: { tokens: 12_400, usd: 3.1, ms: 4_200 },
      relative: { tokens: 0.2, usd: 0.25, ms: 0.3 },
    },
    tasks: [
      {
        task,
        windowDays: 30,
        absolute: { tokens: 1_000, usd: 1, ms: 1_000 },
        relative: { tokens: 0.1, usd: 0.5, ms: 0.2 },
      },
      {
        task: { ...task, id: "unknown", label: "Unknown usage" },
        windowDays: 30,
        absolute: { tokens: 200, usd: null, ms: null },
        relative: { tokens: null, usd: null, ms: null },
      },
      {
        task: { ...task, id: "zero", label: "Measured zero" },
        windowDays: 30,
        absolute: { tokens: 0, usd: 0, ms: 0 },
        relative: { tokens: 0, usd: 0, ms: 0 },
      },
    ],
  };
  const html = page({ stats: { ...model.stats, savings } });
  const summary = html.slice(html.indexOf('aria-labelledby="fix-savings-heading"'));
  const text = visibleText(summary);
  assert.match(text, /Tokens saved 12k tokens per month \(30 days\) · 20% of project usage/);
  assert.match(text, /Cost saved \$3.10 per month \(30 days\) · 25% of project usage/);
  assert.match(text, /Waiting saved 4.2 s per month \(30 days\) · 30% of project usage/);
  assert.match(summary, /aria-expanded="false"/);
  assert.match(text, /Hand a task over −1.0k tokens \(10%\) −\$1.00 \(50%\) −1 s \(20%\)/);
  assert.match(html, new RegExp(`<a[^>]*href="${task.href}"[^>]*>Hand a task over</a>`));
  assert.match(text, /Unknown usage −200 tokens Not measured Not measured/);
  assert.match(text, /Measured zero 0 tokens \(0%\) \$0.00 \(0%\) 0 ms \(0%\)/);
});

test("the URL period scales row and Panel savings and caps excessive shares", () => {
  const scaled = buildFixes(
    fixesInput({
      drafts: measuredDrafts({ windowDays: 10 }),
      taskUsage: new Map([["wf_assign", { windowDays: 30, tokens: 1_000, usd: 1, ms: 1_000 }]]),
    }),
  );
  const fix = findFix(scaled.open, "craft:c-merge")!;
  for (const [period, text] of [
    ["day", "−1.0k tokens · −$0.04 · −400 ms waiting per day"],
    ["week", "−7.0k tokens · −$0.28 · −2.8 s waiting per week"],
  ]) {
    const html = page(scaled, `period=${period}&task=wf_assign`);
    assert.ok(visibleText(html).includes(text));
    assert.ok(
      visibleText(
        render(
          createElement(FixDetail, { fix, actions: createElement("span") }),
          `period=${period}`,
        ),
      ).includes(text),
    );
    assert.match(visibleText(html), /100%\+/);
  }
});

// Owned (ADR-0004): the eval gate on Fixes; with no badges the list shows no Eval column.
test("each fix carries its eval badge and the panel offers a simulation", () => {
  const evalBadges = { "craft:c-merge": { state: "pending" as const, runs: 4 } };
  const on = render(
    createElement(FixesPage, { projectId: "p1", model, now: NOW.toISOString(), evalBadges }),
  );
  assert.match(on, /data-eval-badge="pending"/, "the simulated fix says so");
  assert.match(on, /data-eval-badge="none"/, "a fix never simulated says so");
  assert.match(
    on,
    /href="\/project\/p1\/improvement\/fixes\/[^"]+\/eval"/,
    "the badge opens the eval",
  );
  assert.doesNotMatch(page(), /data-eval-badge/, "no badges: no Eval column");

  const fix = findFix(model.open, "craft:c-merge")!;
  const panel = render(
    createElement(FixDetail, {
      fix,
      actions: createElement("span"),
      gate: createElement("div", { "data-eval-gate": "" }, "Run simulation"),
    }),
  );
  assert.match(panel, /data-eval-gate/);
  assert.doesNotMatch(
    render(createElement(FixDetail, { fix, actions: createElement("span") })),
    /data-eval-gate/,
  );
});

test("session fixes marked applied have their own table, with before, since and what that says; without any, the page is as it was", () => {
  const applied = {
    id: "44444444-4444-4444-8444-444444444444",
    kind: "error_group" as const,
    subjectKey: "save_note|k",
    toolIds: ["save_note"],
    severity: "high" as const,
    occurrences: 57,
    calls: 57,
    sessions: 12,
    toolMs: 4_000,
    argsBytes: 0,
    costUsd: null,
    metrics: { recovered: 2 },
    error: {
      key: "k",
      template: "validation_failed",
      errorClass: "validation" as const,
      noDetail: true,
    },
    windowDays: 30,
    firstSeenAt: NOW.getTime() - 20 * 86_400_000,
    lastSeenAt: NOW.getTime() - 86_400_000,
  };
  const measured = measureFix(
    { times: 57, calls: 57, sessions: 12, windowDays: 30 },
    { times: 3, calls: 3, sessions: 2, days: 9, readAt: NOW.toISOString() },
  );
  const withApplied = buildFixes(
    fixesInput({
      sessionIssues: [],
      sessionApplied: [
        {
          issue: applied,
          appliedAt: new Date(NOW.getTime() - 9 * 86_400_000).toISOString(),
          measured,
        },
      ],
    }),
  );
  const html = render(
    createElement(FixesPage, { projectId: "p1", model: withApplied, now: NOW.toISOString() }),
  );
  const section = table(html, "applied");
  assert.match(section, /data-fix-measured="1"/);
  const text = visibleText(section);
  assert.match(
    text,
    /Applied 1 Fixes you marked applied\. Each reading counts how often the issue happens since\./,
  );
  assert.match(text, /Fix Before Since applied Result/);
  assert.match(text, /Make save_note fail clearly 13 a week 2\.3 a week Working/);
  assert.match(section, /data-fix-verdict="working"/);
  assert.doesNotMatch(text, FORBIDDEN);
  // The Panel: the verdict leads, then before and since with the counts behind them, then the change.
  const fix = withApplied.measured![0]!;
  const panel = visibleText(
    render(createElement(FixDetail, { fix, actions: createElement("span") })),
  );
  assert.match(
    panel,
    /Working .*Since it was applied Working Before 13 a week Since applied 2\.3 a week Before: 57 times in 30 days \(13 a week\)\. Since applied, 9 days: 3 times \(2\.3 a week\)\./,
  );
  assert.doesNotMatch(panel, /Not measured|Today, before the fix/);
  assert.doesNotMatch(panel, FORBIDDEN);
  // No applied session fix: no such table, and the same page as before.
  assert.doesNotMatch(page(), /id="fixes-applied"/);
  assert.equal(
    render(
      createElement(FixesPage, {
        projectId: "p1",
        model: { ...withApplied, measured: [] },
        now: NOW.toISOString(),
      }),
    ),
    page(),
  );
});

test("proven fixes: the rows name the tools and keep every action in the Panel", () => {
  const proven = render(
    createElement(FixesPage, {
      projectId: "p1",
      model: { ...model, provenOnly: true },
      now: NOW.toISOString(),
      archived: [],
    }),
  );
  const list = proven.slice(proven.indexOf("data-fix-tested="));
  assert.doesNotMatch(list, />Affects</);
  assert.doesNotMatch(list, />Copy (prompt|instructions)</);
  assert.doesNotMatch(list, /data-fix-row-archive/, "archive lives in the Panel");
  // The title names the tools: "Merge find_task and assign_task", not "Merge 2 tools".
  const merge = model.open.find((fix) => fix.kind === "merge")!;
  assert.ok(visibleText(list).includes(merge.title.replace(/\s+/g, " ")));
});
