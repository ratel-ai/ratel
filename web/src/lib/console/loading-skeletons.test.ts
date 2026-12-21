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
 * Every console page draws its own header at once (L5). A page is synchronous: it draws its header
 * itself, or the layout of the pages that share it does, outside every Suspense, and its skeletons
 * cover only the body; so the prefetched App Shell carries the header and a click shows the page's
 * title before any read. No `loading.tsx` stands in: one would show its skeleton for every page
 * below it. The guard below walks the app; the tests above pin the skeletons' markup (pages on
 * `HEADER_IN_SKELETON` still draw their header in their skeleton, the rule before).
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
  const crumbs = [...html.matchAll(/<span data-slot="breadcrumb"[^>]*>([^<]*)<\/span>/g)].map(
    (match) => match[1] ?? "",
  );
  return {
    crumbs,
    title: /<h1[^>]*>([^<]*)<\/h1>/.exec(html)?.[1]?.replaceAll("&amp;", "&") ?? "",
  };
}

test("each Catalog skeleton draws its page's real header, crumbs unlinked", () => {
  const home = markup(createElement(CatalogSkeleton, { page: "home" }));
  assert.deepEqual(header(home), { crumbs: [], title: "Context" });
  assert.match(home, /Every tool and skill your agent can use/);
  for (const [page, title] of [
    ["tools", "Tools & Skills"],
    ["skills", "Tools & Skills"],
  ] as const) {
    const html = markup(createElement(CatalogSkeleton, { page }));
    assert.deepEqual(header(html), { crumbs: ["Context"], title });
    assert.doesNotMatch(html, /<a /, "no link before the page knows its project");
  }
});

test("Test a search's skeleton draws the real header, the search box and the first-run panel", () => {
  const html = markup(createElement(PlaygroundSkeleton));
  assert.deepEqual(header(html), { crumbs: ["Context"], title: "Test a search" });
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
  assert.deepEqual(header(ship), { crumbs: [], title: "Shipped" });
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

/** Every page under the console. */
function pageFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return pageFiles(path);
    return entry.name === "page.tsx" ? [path] : [];
  });
}

test("no page draws the generic gray header while it loads", () => {
  const files = pageFiles(APP);
  assert.ok(files.length > 100, "the walk finds the console's pages");
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    assert.ok(
      !source.includes("ProjectRouteSkeleton") || source.includes("header="),
      `${file} draws ProjectRouteSkeleton without the page's header`,
    );
  }
});

/** Every loading.tsx under a folder. */
function loadingFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name === "loading.tsx")
    .map((entry) => join(entry.parentPath, entry.name));
}

test("no loading.tsx is left, in the open-source app or the linked edition's routes", () => {
  const WEB = join(APP, "..", "..", "..");
  const EE_ROUTES = join(WEB, "..", "ee", "src", "src", "routes");
  assert.deepEqual([...loadingFiles(join(APP, "..")), ...loadingFiles(EE_ROUTES)], []);
});

/** The default export's own source: from its signature to its closing brace. */
function defaultFunction(source: string): string | null {
  const start = source.search(/export default (async )?function/);
  if (start < 0) return null;
  const end = source.indexOf("\n}\n", start);
  return source.slice(start, end < 0 ? undefined : end + 2);
}

/**
 * Why a page's source does not draw its header first under the rule before this one, or null:
 * the page returns a Suspense whose fallback is its skeleton with the page's real header. The
 * pages in `HEADER_IN_SKELETON` still follow it; nothing new does.
 */
export function headerFirstProblem(source: string): string | null {
  if (/export default async function/.test(source))
    return /\b(permanentRedirect|redirect)\(/.test(source)
      ? null
      : "awaits before it draws its header: render a skeleton in Suspense first";
  const start = source.search(/export default function/);
  if (start < 0) return "has no default page function";
  if (/^export const instant\b/m.test(source)) return "still opts out with `instant`";
  const body = source.slice(start);
  const returned = /\breturn\s*\(?\s*(<[A-Za-z.]+)/.exec(body)?.[1];
  if (returned !== "<Suspense") return "does not return its Suspense first";
  if (/<Suspense\s+fallback=\{\s*null\s*\}/.test(body)) return "has an empty fallback";
  if (!/<Suspense\s+fallback=/.test(body)) return "has a Suspense without its skeleton";
  return null;
}

/** Whether a page or layout's default export draws a header (`ConsoleHeader`, `PageHeader`, an
 * area's own `…Header`) before any Suspense. */
function drawsHeaderOutside(body: string): boolean {
  const header = body.search(/<[A-Z]\w*Header\b/);
  if (header < 0) return false;
  const suspense = body.search(/<Suspense\b/);
  return suspense < 0 || header < suspense;
}

/**
 * Why a page's source does not draw its header outside its Suspense, or null. A page either
 * redirects (an address with nothing to show), or its default export is synchronous, opts out of
 * nothing, and draws the header before any Suspense: itself, or a layout it sits in draws it for
 * the pages that share it (`layoutHeader`). A Suspense has a skeleton of the body.
 */
export function headerOutsideProblem(source: string, layoutHeader = false): string | null {
  if (/export default async function/.test(source))
    return /\b(permanentRedirect|redirect)\(/.test(source)
      ? null
      : "awaits before it draws its header: draw the header, then the body in Suspense";
  const body = defaultFunction(source);
  if (!body) return "has no default page function";
  if (/^export const instant\b/m.test(source)) return "still opts out with `instant`";
  if (/<Suspense\s+fallback=\{\s*null\s*\}/.test(body)) return "has an empty fallback";
  if (/<Suspense>/.test(body)) return "has a Suspense without its skeleton";
  if (drawsHeaderOutside(body) || layoutHeader) return null;
  return "draws no header outside its Suspense: draw it in the page, or in the layout the pages share";
}

/** Whether a layout between the page and the console's root draws the header of its pages. */
function layoutHeaderAbove(file: string): boolean {
  for (let dir = dirname(file); dir.startsWith(APP); dir = dirname(dir)) {
    const layout = join(dir, "layout.tsx");
    if (!existsSync(layout)) continue;
    const body = defaultFunction(readFileSync(layout, "utf8"));
    if (body && !/export default async function/.test(body) && drawsHeaderOutside(body))
      return true;
  }
  return false;
}

/**
 * The pages that still draw their header inside their skeleton, under the rule before
 * (`headerFirstProblem`). Each area's change moves its pages to the new rule and takes them off
 * this list; the guard fails a page left on it once it draws its header outside.
 */
const HEADER_IN_SKELETON: readonly string[] = [
  "(evals-gate)/project/[projectId]/datasets/[datasetId]/page.tsx",
  "(evals-gate)/project/[projectId]/datasets/page.tsx",
  "(evals-gate)/project/[projectId]/evals/[evalId]/page.tsx",
  "(evals-gate)/project/[projectId]/evals/[evalId]/runs/[runId]/page.tsx",
  "(evals-gate)/project/[projectId]/evals/[evalId]/runs/[runId]/trials/[trialId]/page.tsx",
  "(evals-gate)/project/[projectId]/evals/page.tsx",
  "(repositories-gate)/project/[projectId]/settings/repositories/page.tsx",
  "(sandbox-gate)/project/[projectId]/sandbox-builds/[buildId]/page.tsx",
  "(sandbox-gate)/project/[projectId]/sandbox-builds/new/[step]/page.tsx",
  "(sandbox-gate)/project/[projectId]/sandboxes/[name]/configuration/page.tsx",
  "(sandbox-gate)/project/[projectId]/sandboxes/[name]/page.tsx",
  "(sandbox-gate)/project/[projectId]/sandboxes/[name]/pull-requests/page.tsx",
  "(sandbox-gate)/project/[projectId]/sandboxes/[name]/secrets/page.tsx",
  "(sandbox-gate)/project/[projectId]/sandboxes/[name]/versions/page.tsx",
  "(sandbox-gate)/project/[projectId]/sandboxes/page.tsx",
  "(session-replay)/project/[projectId]/sessions/[sessionId]/page.tsx",
  "(stage-spine)/project/[projectId]/ship/page.tsx",
  "(stage-spine)/project/[projectId]/tasks/[taskId]/page.tsx",
  "(stage-spine)/project/[projectId]/tasks/[taskId]/simulations/[fixId]/page.tsx",
  "(stage-spine)/project/[projectId]/tasks/[taskId]/simulations/page.tsx",
  "(stage-spine)/project/[projectId]/tasks/page.tsx",
  "connect/page.tsx",
  "org/[orgSlug]/billing/page.tsx",
  "org/[orgSlug]/mcp/page.tsx",
  "org/[orgSlug]/page.tsx",
  "org/[orgSlug]/team/page.tsx",
  "project/[projectId]/agent/memory/page.tsx",
  "project/[projectId]/agent/page.tsx",
  "project/[projectId]/agent/routines/page.tsx",
  "project/[projectId]/agent/usage/page.tsx",
  "project/[projectId]/agents/[agent]/page.tsx",
  "project/[projectId]/agents/page.tsx",
  "project/[projectId]/alerts/incidents/[incidentId]/page.tsx",
  "project/[projectId]/calibration/[name]/mismatches/page.tsx",
  "project/[projectId]/calibration/[name]/page.tsx",
  "project/[projectId]/calibration/[name]/selection/[selectionId]/page.tsx",
  "project/[projectId]/catalogs/models/page.tsx",
  "project/[projectId]/catalogs/page.tsx",
  "project/[projectId]/catalogs/prompts/page.tsx",
  "project/[projectId]/catalogs/skills/page.tsx",
  "project/[projectId]/catalogs/tools/page.tsx",
  "project/[projectId]/dashboards/[dashboardId]/page.tsx",
  "project/[projectId]/dashboards/page.tsx",
  "project/[projectId]/dashboards/templates/page.tsx",
  "project/[projectId]/explore/page.tsx",
  "project/[projectId]/health/hallucinations/page.tsx",
  "project/[projectId]/health/page.tsx",
  "project/[projectId]/health/session-issues/page.tsx",
  "project/[projectId]/health/session-issues/sessions/[sessionId]/page.tsx",
  "project/[projectId]/health/tasks/sessions/[sessionId]/page.tsx",
  "project/[projectId]/improvement/adaptive-ranking/[graphKey]/page.tsx",
  "project/[projectId]/improvement/adaptive-ranking/page.tsx",
  "project/[projectId]/improvement/fixes/[fixId]/eval/page.tsx",
  "project/[projectId]/improvement/fixes/page.tsx",
  "project/[projectId]/improvement/page.tsx",
  "project/[projectId]/intents/flows/page.tsx",
  "project/[projectId]/intents/map/page.tsx",
  "project/[projectId]/intents/page.tsx",
  "project/[projectId]/mcp-setup/page.tsx",
  "project/[projectId]/mcp/[server]/page.tsx",
  "project/[projectId]/mcp/page.tsx",
  "project/[projectId]/models/[page]/page.tsx",
  "project/[projectId]/page.tsx",
  "project/[projectId]/playground/page.tsx",
  "project/[projectId]/quality/descriptions/page.tsx",
  "project/[projectId]/quality/experiments/page.tsx",
  "project/[projectId]/quality/page.tsx",
  "project/[projectId]/scorers/[scorerId]/page.tsx",
  "project/[projectId]/scorers/page.tsx",
  "project/[projectId]/self-corrections/page.tsx",
  "project/[projectId]/systems/page.tsx",
  "project/[projectId]/traces/(tabs)/logs/page.tsx",
  "project/[projectId]/traces/(tabs)/page.tsx",
  "project/[projectId]/traces/(tabs)/spans/page.tsx",
  "project/[projectId]/traces/(tabs)/turns/page.tsx",
  "project/[projectId]/traces/[traceId]/page.tsx",
  "project/[projectId]/traces/compare/page.tsx",
  "project/[projectId]/traces/sentiment/page.tsx",
  "project/[projectId]/traces/turns/[turnId]/page.tsx",
  "project/[projectId]/workflows/[agent]/page.tsx",
  "project/[projectId]/workflows/page.tsx",
];

test("every console page draws its header outside its Suspense, or only redirects", () => {
  const problems = pageFiles(APP)
    .map((file) => {
      const page = file.slice(APP.length + 1);
      const source = readFileSync(file, "utf8");
      const outside = headerOutsideProblem(source, layoutHeaderAbove(file));
      if (!HEADER_IN_SKELETON.includes(page)) return [page, outside];
      if (outside === null) return [page, "draws its header outside now: take it off the list"];
      return [page, headerFirstProblem(source)];
    })
    .filter(([, problem]) => problem !== null);
  assert.deepEqual(problems, []);
});

test("every page on the list still exists", () => {
  const pages = new Set(pageFiles(APP).map((file) => file.slice(APP.length + 1)));
  assert.deepEqual(
    HEADER_IN_SKELETON.filter((page) => !pages.has(page)),
    [],
  );
});

test("the guard fails a page that awaits, or draws its header inside its Suspense", () => {
  const awaits = `export default async function Page({ params }) {
  const { projectId } = await params;
  return <TracesView projectId={projectId} />;
}
`;
  assert.match(headerOutsideProblem(awaits) ?? "", /awaits before it draws its header/);
  const header = `export default function Page({ params }) {
  return (
    <Page>
      <ConsoleHeader title="Traces" />
      <Suspense fallback={<TracesSkeleton />}>
        {params.then(({ projectId }) => <TracesBody projectId={projectId} />)}
      </Suspense>
    </Page>
  );
}
`;
  assert.equal(headerOutsideProblem(header), null);
  assert.equal(
    headerOutsideProblem(header.replace("<TracesSkeleton />", "null")),
    "has an empty fallback",
  );
  assert.match(headerOutsideProblem(`export const instant = false;\n${header}`) ?? "", /instant/);
  const inside = `export default function Page(props) {
  return (
    <Suspense fallback={<TracesSkeleton />}>
      <Content {...props} />
    </Suspense>
  );
}
`;
  assert.match(headerOutsideProblem(inside) ?? "", /draws no header outside/);
  assert.equal(headerOutsideProblem(inside, true), null, "a layout draws it for its pages");
  assert.equal(headerFirstProblem(inside), null, "the rule before accepted it");
  const late = `export default function Page(props) {
  return (
    <Suspense fallback={<Skeleton />}>
      <ConsoleHeader title="Late" />
    </Suspense>
  );
}
`;
  assert.match(headerOutsideProblem(late) ?? "", /draws no header outside/);
  const redirect = `export default async function Old({ params }) {
  redirect(\`/project/\${(await params).projectId}/traces\`);
}
`;
  assert.equal(headerOutsideProblem(redirect), null);
});
