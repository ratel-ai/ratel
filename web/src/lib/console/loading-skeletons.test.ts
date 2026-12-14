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
 * Every console page draws its own header at once (L5). A page is synchronous: it renders its own
 * skeleton, with the page's real header, as the fallback of a Suspense around everything it
 * reads, so the prefetched App Shell carries it and a click shows the page's title before any
 * read. No `loading.tsx` stands in: one would show its skeleton for every page below it. The
 * guard below walks the app; the tests above pin the skeletons' markup.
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

/**
 * Why a page's source does not draw its header first, or null. A page either redirects (an
 * address with nothing to show: it needs no boundary of its own), or its default export is
 * synchronous, opts out of nothing, and returns a Suspense with a fallback before anything else.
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

test("every console page draws its header first, or only redirects", () => {
  const problems = pageFiles(APP)
    .map((file) => [file.slice(APP.length + 1), headerFirstProblem(readFileSync(file, "utf8"))])
    .filter(([, problem]) => problem !== null);
  assert.deepEqual(problems, []);
});

test("the guard fails a page that awaits before its header", () => {
  const awaits = `export default async function Page({ params }) {
  const { projectId } = await params;
  return <TracesView projectId={projectId} />;
}`;
  assert.match(headerFirstProblem(awaits) ?? "", /awaits before it draws its header/);
  const header = `export default function Page(props) {
  return (
    <Suspense fallback={<TracesSkeleton />}>
      <Content {...props} />
    </Suspense>
  );
}`;
  assert.equal(headerFirstProblem(header), null);
  assert.equal(
    headerFirstProblem(header.replace("<TracesSkeleton />", "null")),
    "has an empty fallback",
  );
  assert.match(headerFirstProblem(`export const instant = false;\n${header}`) ?? "", /instant/);
  const redirect = `export default async function Old({ params }) {
  redirect(\`/project/\${(await params).projectId}/traces\`);
}`;
  assert.equal(headerFirstProblem(redirect), null);
});
