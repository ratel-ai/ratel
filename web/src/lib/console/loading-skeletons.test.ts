import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CalibrationDetailSkeleton,
  MismatchesSkeleton,
  SelectionSkeleton,
} from "@/components/console/calibration/CalibrationSkeletons";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { ShipSkeleton } from "@/components/console/lineage/ShipSkeleton";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { PlaygroundSkeleton } from "@/components/console/playground/PlaygroundSkeleton";
import { SessionSkeleton } from "@/components/console/session-chat/SessionSkeleton";
import { TraceCompareSkeleton } from "@/components/console/traces/compare/TraceCompareSkeleton";
import {
  ListSkeleton,
  RunsSkeleton,
  TraceSkeleton,
} from "@/components/console/traces/TracesSkeletons";

/**
 * Upstream's loading skeletons for the catalogs, the playground, trace compare and the
 * organization's MCP page: each route draws a skeleton in its own page's shape while it loads,
 * instead of the project overview's (or nothing), with the page's real header.
 */

const APP = join(dirname(fileURLToPath(import.meta.url)), "../../app/(console)");

function markup(element: ReactElement): string {
  return renderToStaticMarkup(element);
}

function count(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

test("the catalog explorer's skeleton draws the tree beside the detail", () => {
  const html = markup(createElement(CatalogSkeleton, { page: "home" }));
  assert.match(html, /role="status"/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /Loading catalog…/);
  assert.match(html, /w-80 shrink-0/, "the tree column");
  assert.doesNotMatch(html, /lg:grid-cols-4/, "no numbers row");
});

test("the catalog table's skeleton draws four numbers above ten rows", () => {
  const html = markup(createElement(CatalogSkeleton, { page: "tools" }));
  assert.match(html, /Loading catalog…/);
  assert.match(html, /lg:grid-cols-4/);
  assert.equal(count(html, "flex h-24 flex-col"), 4, "four numbers");
  assert.equal(count(html, "flex h-9 items-center"), 10, "ten rows");
  assert.doesNotMatch(html, /w-80 shrink-0/, "no tree");
});

test("the organization integrations skeleton draws a header with a description, and its two sections", () => {
  const html = markup(createElement(OrgSkeleton, { variant: "integrations" }));
  assert.match(html, /role="status"/);
  assert.match(html, /Loading…/);
  assert.match(html, /w-96 max-w-full/, "the connect picker");
  assert.match(html, /h-48 w-full/, "the example panel");
  assert.notEqual(
    html,
    markup(createElement(OrgSkeleton, { variant: "integrations", body: true })),
    "the page form draws its header",
  );
});

/** The h1 a skeleton draws, and the crumbs before it (plain text: no project yet). */
function header(html: string): { crumbs: string[]; title: string } {
  const crumbs = [...html.matchAll(/<span class="shrink-0 text-xl[^"]*">([^<]*)<\/span>/g)].map(
    (match) => match[1] ?? "",
  );
  return { crumbs, title: /<h1[^>]*>([^<]*)<\/h1>/.exec(html)?.[1] ?? "" };
}

test("each Catalog skeleton draws its page's real header, crumbs unlinked", () => {
  const home = markup(createElement(CatalogSkeleton, { page: "home" }));
  assert.deepEqual(header(home), { crumbs: [], title: "Catalog" });
  assert.match(home, /Every tool and skill your agent can use/);
  for (const [page, title] of [
    ["tools", "Tools"],
    ["skills", "Skills"],
  ] as const) {
    const html = markup(createElement(CatalogSkeleton, { page }));
    assert.deepEqual(header(html), { crumbs: ["Catalog"], title });
    assert.doesNotMatch(html, /<a /, "no link before the page knows its project");
  }
});

test("Test a search's skeleton draws the real header, the search box and the first-run panel", () => {
  const html = markup(createElement(PlaygroundSkeleton));
  assert.deepEqual(header(html), { crumbs: ["Catalog"], title: "Test a search" });
  assert.match(html, /See which tools your agent finds for an ask, and why\./);
  assert.match(html, /border-line-strong bg-raised/, "the search box's frame");
  assert.match(html, />Try</, "the suggested asks' row");
  assert.match(html, /See which tools your agent would find/, "the first-run panel");
});

test("the Traces skeletons draw the real title and tabs, the current one selected", () => {
  const tabs = (html: string) =>
    [...html.matchAll(/<span class="([^"]*)">(Sessions|Turns|Spans|Logs)<\/span>/g)].map(
      (match) => `${match[2]}${match[1]?.includes("bg-selected") ? "*" : ""}`,
    );
  const sessions = markup(createElement(RunsSkeleton));
  assert.equal(header(sessions).title, "Traces");
  assert.deepEqual(tabs(sessions), ["Sessions*", "Turns", "Spans", "Logs"]);
  assert.deepEqual(tabs(markup(createElement(RunsSkeleton, { tab: "turns" }))), [
    "Sessions",
    "Turns*",
    "Spans",
    "Logs",
  ]);
  assert.deepEqual(tabs(markup(createElement(ListSkeleton, { tab: "logs" }))), [
    "Sessions",
    "Turns",
    "Spans",
    "Logs*",
  ]);
  const trace = markup(createElement(TraceSkeleton));
  assert.deepEqual(header(trace).crumbs, ["Traces"]);
  assert.match(trace, />Timeline</);
  assert.match(trace, /Started /);
});

test("Ship and a session draw their real headers while they load", () => {
  const ship = markup(createElement(ShipSkeleton));
  assert.deepEqual(header(ship), { crumbs: [], title: "Ship" });
  assert.match(ship, /What went live, and the fix each change came from\./);
  assert.match(ship, />Change<\/th>/);
  assert.deepEqual(header(markup(createElement(SessionSkeleton))).crumbs, ["Sessions"]);
});

/** The older detail pages' header: the back link, the eyebrow and the h1, as the skeleton draws them. */
function detailHeader(html: string): { back: string; eyebrow: string; title: string } {
  const text = (pattern: RegExp) =>
    (pattern.exec(html)?.[1] ?? "").replace(/<span aria-hidden="true"[^>]*><\/span>/g, "…");
  return {
    back: text(
      /<span class="inline-flex w-fit[^"]*"><span aria-hidden="true">←<\/span>((?:<span[^>]*><\/span>|[^<])*)</,
    ),
    eyebrow: text(/class="eyebrow">((?:<span[^>]*><\/span>|[^<])*)</),
    title: text(/<h1[^>]*>(.*?)<\/h1>/),
  };
}

test("trace compare and the calibration pages draw their real header while they load, no link yet", () => {
  const compare = markup(createElement(TraceCompareSkeleton));
  assert.deepEqual(detailHeader(compare), {
    back: "All traces",
    eyebrow: "Trace comparison",
    title: "Compare traces",
  });
  assert.match(compare, />Trace A</);
  assert.match(compare, />Trace B</);
  assert.match(compare, /Compare trace-level telemetry across two selected runs\./);
  assert.deepEqual(detailHeader(markup(createElement(CalibrationDetailSkeleton))), {
    back: "All calibration experiments",
    eyebrow: "…",
    title: "…",
  });
  assert.deepEqual(detailHeader(markup(createElement(MismatchesSkeleton))), {
    back: "Back to …",
    eyebrow: "Calibration mismatches",
    title: "…",
  });
  assert.deepEqual(detailHeader(markup(createElement(SelectionSkeleton))), {
    back: "Back to …",
    eyebrow: "Selection inspector",
    title: "…",
  });
  for (const skeleton of [
    TraceCompareSkeleton,
    CalibrationDetailSkeleton,
    MismatchesSkeleton,
    SelectionSkeleton,
  ]) {
    const html = markup(createElement(skeleton));
    assert.doesNotMatch(html, /<a /, "no link before the page knows its project");
    assert.doesNotMatch(html, /card-enter/, "the header holds still when the page lands");
  }
});

/** Every loading.tsx under the app. */
function loadingFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return loadingFiles(path);
    return entry.name === "loading.tsx" ? [path] : [];
  });
}

test("no loading.tsx draws the generic gray header", () => {
  const files = loadingFiles(join(APP, ".."));
  assert.ok(files.length > 20, "the walk finds the app's loading files");
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    assert.ok(
      !source.includes("ProjectRouteSkeleton") || source.includes("header="),
      `${file} draws ProjectRouteSkeleton without the page's header`,
    );
  }
});

const ROUTES: Array<{ route: string; expected: ReactElement }> = [
  {
    route: "project/[projectId]/catalogs",
    expected: createElement(CatalogSkeleton, { page: "home" }),
  },
  {
    route: "project/[projectId]/catalogs/tools",
    expected: createElement(CatalogSkeleton, { page: "tools" }),
  },
  {
    route: "project/[projectId]/catalogs/skills",
    expected: createElement(CatalogSkeleton, { page: "skills" }),
  },
  {
    route: "project/[projectId]/playground",
    expected: createElement(PlaygroundSkeleton),
  },
  {
    route: "project/[projectId]/traces/compare",
    expected: createElement(TraceCompareSkeleton),
  },
  {
    route: "project/[projectId]/calibration/[name]",
    expected: createElement(CalibrationDetailSkeleton),
  },
  {
    route: "project/[projectId]/calibration/[name]/mismatches",
    expected: createElement(MismatchesSkeleton),
  },
  {
    route: "project/[projectId]/calibration/[name]/selection/[selectionId]",
    expected: createElement(SelectionSkeleton),
  },
  {
    route: "org/[orgSlug]/mcp",
    expected: createElement(OrgSkeleton, { variant: "integrations" }),
  },
];

for (const { route, expected } of ROUTES) {
  test(`${route} has a loading.tsx that draws its own page's skeleton`, async () => {
    const file = join(APP, route, "loading.tsx");
    assert.ok(existsSync(file), `${route}/loading.tsx exists`);
    const loading = (await import(file)) as { default: () => ReactElement };
    assert.equal(markup(loading.default()), markup(expected));
  });
}
