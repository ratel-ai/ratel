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
import { FIXES_PAGE_HEADER, FixesBody } from "@/components/console/fixes/FixesPage";
import { FixesSkeleton } from "@/components/console/fixes/FixesSkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { buildFixes } from "@/lib/views/fixes/build";
import { findFix, fixStats } from "@/lib/views/fixes/select";
import { measureFix } from "@/lib/views/fixes/session-effect";
import { shippedByFix, shippedFor } from "@/lib/views/fixes/shipped";
import { fixesInput, measuredDrafts, NOW } from "@/lib/views/fixes/test-fixtures";
import type { Fix, FixesModel } from "@/lib/views/fixes/types";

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
    createElement(FixesBody, {
      projectId: "p1",
      model: { ...model, ...over },
      now: NOW.toISOString(),
    }),
    search,
  );

/** Words the product never shows (DESIGN.md, The product's nouns). */
const FORBIDDEN = /workflow|tool craft|suggestion|proposal|signal|craft|jev|bm25|topic|\u2014/i;

/** One table's markup (`tested`, `untested`, `applied`), from its anchor to the next table's. */
function table(html: string, group: string): string {
  const start = html.indexOf(`id="fixes-${group}"`);
  assert.ok(start >= 0, `no ${group} table`);
  const next = html.indexOf('id="fixes-', start + 1);
  return html.slice(start, next < 0 ? undefined : next);
}

/** The body rows of a table's markup. */
function rows(html: string): string[] {
  const body = html.slice(html.indexOf("<tbody>"), html.indexOf("</tbody>"));
  return body.split("<tr").slice(1);
}

test("one h1 without the old group, one sentence, the count, the tables, then the savings", () => {
  // The route draws the header, then the body.
  const html = render(createElement(ConsoleHeader, FIXES_PAGE_HEADER)) + page();
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.match(html, /<h1[^>]*>Need you<\/h1>/);
  assert.doesNotMatch(html, /<a[^>]*href="\/project\/p1\/improvement"[^>]*>Improvements<\/a>/);
  assert.match(html, /Changes that would make your agent find and finish more\./);
  const text = visibleText(html);
  // No row of numbers above the savings (RAT-2221).
  assert.doesNotMatch(text, /Open fixes|Strong evidence|Issues they resolve/);
  assert.doesNotMatch(html, /aria-label="Evidence:/);
  assert.match(text, /Potential savings/);
  assert.doesNotMatch(text, /Model calls saved/);
  assert.match(text, /8 fixes to review/);
  // The queue leads; what the fixes would save follows it.
  assert.ok(html.indexOf('id="fixes-untested"') < html.indexOf("Potential savings"));
});

test("two tables by test: what past runs measured first, with its effect; the rest after, without", () => {
  const html = page();
  const text = visibleText(html);
  // The fixture's one replay measured a rewrite; nothing measured the other seven.
  assert.match(text, /Tested 1 /);
  assert.match(text, /Not tested yet 7 /);
  assert.ok(html.indexOf('id="fixes-tested"') < html.indexOf('id="fixes-untested"'));
  assert.match(html, /<caption class="sr-only">Tested fixes, biggest effect first<\/caption>/);
  assert.match(
    html,
    /<caption class="sr-only">Fixes not tested yet, biggest effect first<\/caption>/,
  );
  assert.match(visibleText(table(html, "tested")), /Fix Problem Measured effect Evidence/);
  assert.match(visibleText(table(html, "untested")), /Fix Problem Evidence/);
  assert.doesNotMatch(table(html, "untested"), /Measured effect/);
  // The tested row says what the replay found.
  assert.match(visibleText(table(html, "tested")), /\+40 pts found/);
  // No more tables by what you do.
  assert.doesNotMatch(text, /Change your tools|Update descriptions \d/);
  // Everything measured: no untested table; nothing measured: no tested table.
  const tested = model.open.filter((fix) => fix.id === "rewrite:mq-lookup");
  assert.doesNotMatch(page({ open: tested }), /id="fixes-untested"/);
  const untested = model.open.filter((fix) => fix.id !== "rewrite:mq-lookup");
  assert.doesNotMatch(page({ open: untested }), /id="fixes-tested"/);
});

test("a row: the kind's mark, the title with its tools in mono, the task and intent, the problem, the evidence", () => {
  const html = page();
  const untested = table(html, "untested");
  const merge = rows(untested).find((row) => row.includes('data-fix-kind="merge"'))!;
  // The title names the tools, in mono; the why waits in the Panel.
  assert.match(visibleText(merge), /Merge find_task and assign_task/);
  assert.match(merge, /<span class="font-mono[^"]*">find_task<\/span>/);
  assert.doesNotMatch(visibleText(merge), /precedes/);
  // The title names both tools, so under it: the task with its color, and the intent; each filters.
  assert.match(merge, /href="\/project\/p1\/improvement\/fixes\?task=wf_assign"/);
  assert.match(merge, /class="size-2 shrink-0 rounded-\[2px\] bg-chart-1"/);
  assert.doesNotMatch(merge, /href="\/project\/p1\/improvement\/fixes\?tool=find_task"/);
  // The problem: the issue's words and its figure.
  assert.match(visibleText(merge), /Two tools always run together 50%/);
  // No effect column here, and no invented figure.
  assert.doesNotMatch(visibleText(merge), /Not measured|model calls in all/);
  // Evidence as three cells and its word.
  // The Evidence column's cell (the same reading also sits under the title for a phone).
  const evidence = (row: string) => row.slice(row.lastIndexOf("data-evidence="));
  assert.match(evidence(merge), /^data-evidence="strong"/);
  assert.equal(evidence(merge).match(/class="size-1\.5 bg-fg-muted"/g)?.length, 3);
  const tighten = rows(untested).find((row) => row.includes('data-fix-kind="schema"'))!;
  assert.equal(evidence(tighten).match(/class="size-1\.5 bg-fg-muted"/g)?.length, 1);
  assert.equal(evidence(tighten).match(/class="size-1\.5 bg-mark-faint"/g)?.length, 2);
  // A fix with more tasks than fit says how many more.
  const retry = rows(untested).find((row) => row.includes('data-fix-kind="fail-clearly"'))!;
  assert.match(retry, /class="size-2 shrink-0 rounded-\[2px\] bg-chart-4"/);
  // A fix with no tool, task or intent applies to the whole project.
  const padding = rows(untested).find((row) => row.includes('data-fix-kind="fewer-results"'))!;
  assert.match(visibleText(padding), /Whole project/);
  // A replay of past searches is the rewrite's measured effect.
  assert.match(visibleText(rows(table(html, "tested"))[0]!), /\+40 pts found/);
});

test("each row has its one action by what you do, shown on hover", () => {
  const html = page();
  const untested = rows(table(html, "untested"));
  for (const row of untested.filter((row) => !row.includes('data-fix-group="descriptions"'))) {
    assert.equal(row.match(/>Copy prompt</g)?.length, 1, "Copy prompt on every tool change");
    assert.doesNotMatch(row, />Dismiss</, "Dismiss waits in the Panel");
    assert.match(
      row,
      /data-fix-row-action=""[^>]*>|class="[^"]*opacity-0[^"]*"[^>]*data-fix-row-action/,
    );
  }
  // A description is updated on Quality › Descriptions: the rewrite open, else its tool.
  assert.match(
    rows(table(html, "tested"))[0]!,
    /<a[^>]*href="\/project\/p1\/quality\/descriptions\?peek=rewrite%3Amq-lookup"[^>]*>Update description/,
  );
  const description = untested.find((row) => row.includes('data-fix-group="descriptions"'))!;
  assert.match(
    description,
    /<a[^>]*href="\/project\/p1\/quality\/descriptions\?tool=assign_task"[^>]*>Update description/,
  );
  // Apply lives on Quality, not here.
  assert.doesNotMatch(html, /Apply rewrite|>Revert</);
});

test("applied rewrites are counted under the tables, a link to Quality", () => {
  assert.match(
    page(),
    /<a[^>]*href="\/project\/p1\/quality\/descriptions"[^>]*>1 applied rewrite on Quality/,
  );
});

test("filters from the URL: kind, task and tool as menus, intent as a chip", () => {
  const all = page();
  for (const label of ["Kind of fix", "Task", "Tool"])
    assert.match(all, new RegExp(`aria-label="${label}"`));
  assert.match(visibleText(all), /All kinds All tasks All tools/);
  const rewrites = page({}, "?kind=rewrite");
  assert.match(visibleText(rewrites), /2 of 8 fixes to review/);
  // The filter moves the counts of both tables.
  assert.match(visibleText(rewrites), /Tested 1 .*Not tested yet 1 /);
  const tool = page({}, "?tool=lookup_order");
  assert.match(visibleText(tool), /1 of 8 fixes to review/);
  assert.doesNotMatch(tool, /id="fixes-untested"/, "a table with no match is left out");
  const task = page({}, "?task=wf_notify");
  assert.match(visibleText(task), /2 of 8 fixes to review/);
  assert.doesNotMatch(task, /id="fixes-tested"/);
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
      createElement(FixesBody, { projectId: "p1", model, now: NOW.toISOString(), releases }),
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
  assert.doesNotMatch(empty, /href="\/project\/p1\/quality"[^>]*>Analyse searches on Quality/);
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
  assert.match(
    text,
    /^ ?Merge tools Not measured 50% of turns Today, before the fix Strong Seen 40 times in this window/,
  );

  assert.match(html, /data-testid="actions"/);
  // The pins open where each thing lives.
  assert.match(html, /href="\/project\/p1\/catalogs\/tools\?highlight=find_task"/);
  assert.match(html, /href="\/project\/p1\/health\/tasks\/wf_assign"/);
  assert.match(html, /href="\/project\/p1\/intents\?peek=t_handover"/);
  // The drawing of the change stays for drafted kinds; the numbers wait behind Details.
  assert.match(html, /data-kind-motion="merge_tools"/);
  assert.match(text, /Details How it adds up, and the tools today/);
});

test("the panel tells a rewrite with its before and after, its issue, and where to apply it", () => {
  const fix = findFix(model.open, "rewrite:mq-lookup")!;
  const html = render(
    createElement(FixDetail, { fix, actions: createElement("span", { "data-testid": "actions" }) }),
  );
  const text = visibleText(html);
  assert.match(text, /41% of lists Today, before the fix Solid Missed 12 searches · Seen it run/);
  assert.match(
    text,
    /Searchable description Now Look up an order\. After the rewrite Look up an order\. Use for order status, tracking and where is my order\./,
  );
  assert.match(html, /<ins[^>]*>Use for order status, tracking and where is my order\.<\/ins>/);
  // Each issue a compact row: its title, its sentence on one quiet line, and the number Agent health shows.
  assert.match(
    text,
    /The issue it resolves Wrong tool keeps showing up lookup_order rides into 41% of lists and is picked in 1%\. 41% of lists Open in Agent health/,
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
  assert.match(text, /50% of turns Today, before the fix Early Seen 6 times in this window/);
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
  assert.match(text, /50% of turns Today, before the fix Strong 10 of 20 turns/);
  assert.match(html, /data-today-figure=""/);
  assert.match(
    text,
    /The 2 issues it resolves Wrong tool keeps showing up assign_task rides into 30% of lists and is never picked\. 50% of turns/,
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
    /data-caveat="runtime"[\s\S]*Description rewrites may not reach your agent yet/,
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
  assert.match(text, /Searchable description Before .* Now, applied /);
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
  assert.match(text, /The 5 issues it resolves/);
  assert.match(text, /Issue c/);
  assert.doesNotMatch(text, /Issue d/);
  assert.match(text, /And 2 more issues in Agent health/);
});

test("a shipped fix reads Shipped with its version in the list and the panel, linking to Ship (RC-72)", () => {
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

  const on = render(
    createElement(FixesBody, { projectId: "p1", model, now: NOW.toISOString(), shipped }),
  );
  assert.match(table(on, "untested"), /data-fix-shipped="v2\.5\.0"[\s\S]*Shipped in v2\.5\.0/);
  assert.equal(on.match(/data-fix-shipped=/g)?.length, 1, "only the shipped fix");
  assert.doesNotMatch(
    page(),
    /data-fix-shipped|Shipped in/,
    "flag off (no shipments read): unchanged",
  );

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
    /Shipped Shipped in v2\.5\.0 Oct 31, 2026, 11:00:00 UTC Open on Ship/,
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
  const measured = buildFixes(fixesInput({ drafts: measuredDrafts({ ms: 20_000 }) }));
  const fix = findFix(measured.open, "craft:c-merge")!;
  assert.equal(fix.effect?.value, "−10k tokens · −$0.40 · −20 s waiting per month");
  const row = rows(table(page(measured), "tested")).find((html) =>
    html.includes('data-fix-kind="merge"'),
  )!;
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
  const measured = buildFixes(
    fixesInput({
      drafts: measuredDrafts({ windowDays: 10 }),
      taskUsage: new Map([["wf_assign", { windowDays: 30, tokens: 1_000, usd: 1, ms: 1_000 }]]),
    }),
  );
  const fix = findFix(measured.open, "craft:c-merge")!;
  for (const [period, text] of [
    ["day", "−1.0k tokens · −$0.04 · −400 ms waiting per day"],
    ["week", "−7.0k tokens · −$0.28 · −2.8 s waiting per week"],
  ]) {
    const html = page(measured, `period=${period}&task=wf_assign`);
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
    createElement(FixesBody, { projectId: "p1", model, now: NOW.toISOString(), evalBadges }),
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
    createElement(FixesBody, { projectId: "p1", model: withApplied, now: NOW.toISOString() }),
  );
  const section = table(html, "applied");
  assert.match(section, /data-fix-measured="1"/);
  const text = visibleText(section);
  assert.match(
    text,
    /Applied 1 Fixes you marked applied\. Each reading counts how often the issue happens since\./,
  );
  assert.match(text, /Fix Affects Before Since applied Result/);
  assert.match(text, /Make it fail clearly .*13 a week 2\.3 a week Working/);
  assert.match(section, /data-fix-verdict="working"/);
  // The row shows the short title ("Make it fail clearly"), so the tool it leaves out is a pin.
  assert.match(section, /href="\/project\/p1\/improvement\/fixes\?tool=save_note"/);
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
      createElement(FixesBody, {
        projectId: "p1",
        model: { ...withApplied, measured: [] },
        now: NOW.toISOString(),
      }),
    ),
    page(),
  );
});

test("proven fixes: no copy in the rows, and the archive box with the row's action on hover", () => {
  const html = render(
    createElement(FixesBody, {
      projectId: "p1",
      model: { ...model, provenOnly: true },
      now: NOW.toISOString(),
      archived: [],
    }),
  );
  const untested = table(html, "untested");
  // With no copy in the rows, each table says where the instructions are.
  assert.match(
    visibleText(untested),
    /Not tested yet 7 Open a fix for the instructions for your coding agent\./,
  );
  for (const row of rows(untested)) assert.doesNotMatch(row, />Copy (prompt|instructions)</);
  const archives = (untested.match(/data-fix-row-archive=""/g) ?? []).length;
  assert.ok(archives > 0, "a fix that can be archived has its box");
  // The box sits in the row's action, which shows on hover or focus only.
  for (const row of rows(untested).filter((row) => row.includes("data-fix-row-archive"))) {
    const action = row.slice(row.indexOf("data-fix-row-action"));
    assert.match(action, /data-fix-row-archive=""/);
  }
  assert.match(untested, /\[tr:hover_&amp;\]:opacity-100/);
  // Off, as before: the copy in the row.
  const off = table(
    render(
      createElement(FixesBody, { projectId: "p1", model, now: NOW.toISOString(), archived: [] }),
    ),
    "untested",
  );
  assert.match(off, />Copy prompt</);
  assert.doesNotMatch(off, /Open a fix for the instructions/);
});

test("a tested fix of an issue that slowed tasks down shows its friction as an icon; an untested one does not", () => {
  const friction = { from: "7.9%", to: "6.5%" };
  const fix = { ...findFix(model.open, "craft:c-merge")!, id: "session:abc", friction };
  const badge = {
    state: "done" as const,
    verdict: "better" as const,
    before: { passed: 4, total: 10, passRate: 0.4, score: null },
    after: { passed: 7, total: 10, passRate: 0.7, score: null },
    runs: 10,
    finishedAt: null,
    stale: false,
  };
  const list = (item: Fix, evals: Record<string, typeof badge>, provenOnly = true) =>
    render(
      createElement(FixesBody, {
        projectId: "p1",
        model: { ...model, open: [item], ...(provenOnly ? { provenOnly: true as const } : {}) },
        now: NOW.toISOString(),
        evalBadges: evals,
      }),
    );
  const html = table(list(fix, { [fix.id]: badge }), "tested");
  assert.match(html, /data-effect-measure="friction"[\s\S]*lucide-traffic-cone/);
  assert.match(html, /class="sr-only">Friction from 7\.9% to 6\.5% of tasks</);
  // The figure waits in the tooltip, as every other effect.
  assert.doesNotMatch(html.replace(/<span class="sr-only">[^<]*<\/span>/g, ""), /7\.9%/);
  const plain = { ...fix, friction: undefined };
  assert.doesNotMatch(list(plain, { [fix.id]: badge }), /traffic-cone/);
  assert.doesNotMatch(
    list(fix, { [fix.id]: badge }, false),
    /traffic-cone/,
    "behind sessionIssues",
  );
  const untested = { ...fix, gain: null, effect: null };
  assert.doesNotMatch(table(list(untested, {}), "untested"), /traffic-cone/);
});

test("a tested tool to build shows the refused requests it did, and no gain in tasks", () => {
  const fix = { ...findFix(model.open, "craft:c-merge")!, id: "ability:abc" };
  const badge = {
    state: "done" as const,
    verdict: "better" as const,
    before: { passed: 5, total: 13, passRate: 5 / 13, score: null },
    after: { passed: 12, total: 13, passRate: 12 / 13, score: null },
    runs: 13,
    finishedAt: null,
    stale: false,
    newTool: { refused: 8, solved: 7, good: 5, broken: 0 },
  };
  const list = (broken: number) =>
    render(
      createElement(FixesBody, {
        projectId: "p1",
        model: { ...model, open: [fix] },
        now: NOW.toISOString(),
        evalBadges: { [fix.id]: { ...badge, newTool: { ...badge.newTool, broken } } },
      }),
    );
  const html = table(list(0), "tested");
  // An icon, as the other effects: its figure is in the tooltip and read out to a screen reader.
  assert.match(html, /data-effect-measure="requests"/);
  assert.match(html, /the agent did 7 of 8 requests it had refused/);
  assert.doesNotMatch(visibleText(html), /Task completion|Cost per successful task/);
  // One good run broken, and it waits with the others.
  assert.doesNotMatch(table(list(1), "untested"), /data-test-requests/);
});
