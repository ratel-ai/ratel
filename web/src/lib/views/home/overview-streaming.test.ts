import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createElement, type ReactElement, type ReactNode, Suspense, use } from "react";
import {
  PANEL_WAIT_MS,
  panelInTime,
  readPanel,
} from "@/components/console/home/focused/agent-panel";
import {
  FocusedOverviewView,
  OverviewFrame,
  OverviewSections,
} from "@/components/console/home/focused/FocusedOverviewView";
import { OverviewGrid } from "@/components/console/home/focused/OverviewGrid";
import type { LayoutActions } from "@/components/console/home/focused/OverviewLayout";
import type { WidgetBodies } from "@/components/console/home/focused/widget-bodies";
import { OverviewStatusSkeleton } from "@/components/console/home/OverviewSkeleton";
import type { CardLook } from "@/lib/contracts/card-look";
import type { FocusedOverviewData } from "@/lib/views/home/focused-load";
import {
  DEFAULT_LAYOUT,
  OVERVIEW_WIDGETS,
  placementTitle,
  visibleWidgets,
} from "@/lib/views/overview-layout/domain/layout";
import { PROJECT_ID, render, visibleText } from "@/lib/views/tasks/test-support";

/** The Overview streams: its frame goes out before its data, and each section fills on its own. */

const AT = "2026-11-24T12:00:00.000Z";
const PROJECT = { id: PROJECT_ID, name: "Support bot", slug: "support-bot", isDemo: false };
const LOADING = Object.fromEntries(OVERVIEW_WIDGETS.map((id) => [id, null])) as WidgetBodies;

/** A section whose data never lands. */
function Pending(): ReactNode {
  use(new Promise<never>(() => {}));
  return "LOADED";
}

const section = (fallback: ReactNode) =>
  createElement(Suspense, { fallback }, createElement(Pending));

test("the Overview's header and widget frames render before any section's data", () => {
  const html = render(
    createElement(OverviewFrame, {
      project: PROJECT,
      initial: { layout: DEFAULT_LAYOUT, revision: "0.0", undo: null },
      layoutActions: null,
      telemetry: new Promise<boolean>(() => {}),
      status: section(createElement(OverviewStatusSkeleton)),
      actions: "TOUR",
      agentPanel: section(null),
      body: section(createElement(OverviewGrid, { bodies: LOADING, items: {} })),
      contextPanel: section("CONTEXT SKELETON"),
    }),
    { pathname: `/project/${PROJECT_ID}` },
  );
  const text = visibleText(html);
  assert.match(html, /<h1\b[^>]*>[\s\S]*Support bot[\s\S]*<\/h1>/, "the title is the project's");
  assert.match(text, /TOUR/, "the page's own actions are there");
  assert.doesNotMatch(text, /LOADED/, "no section has its data");
  assert.doesNotMatch(text, /Receiving data|No data yet/, "the status waits for its data");
  for (const card of visibleWidgets(DEFAULT_LAYOUT)) {
    assert.match(html, new RegExp(`data-card="${card.id}"`), `${card.id} has its frame`);
    assert.match(text, new RegExp(`Loading ${placementTitle(card)}`), `${card.id} is a skeleton`);
  }
  assert.match(text, /CONTEXT SKELETON/);
});

/** The Overview's body with this in the place of the agent's panel, above the widgets. */
const sections = (agentPanel: ReactNode) =>
  visibleText(
    render(
      createElement(OverviewSections, {
        project: PROJECT,
        initial: { layout: DEFAULT_LAYOUT, revision: "0.0", undo: null },
        layoutActions: null,
        telemetry: true,
        agentPanel,
        body: "WIDGETS",
      }),
    ),
  );

test("the widgets under the agent's panel come with it: they never move when it shows", () => {
  assert.match(sections("PANEL"), /PANEL\s*WIDGETS/);
  const waiting = sections(new Promise<never>(() => {}));
  assert.doesNotMatch(waiting, /WIDGETS/);
  assert.match(waiting, /Loading page/);
});

const PANEL = createElement("p", null, "PANEL");
const PLAIN = Promise.resolve<CardLook>("plain");

test("a panel that is read in time comes together with the widgets, and leaves no timer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const panel = Promise.withResolvers<ReactElement>();
  const inTime = panelInTime(panel.promise, PLAIN);
  t.mock.timers.tick(PANEL_WAIT_MS - 1);
  panel.resolve(PANEL);
  const shown = await inTime;
  assert.equal(shown, PANEL);
  const cleared = t.mock.method(globalThis, "clearTimeout");
  await panelInTime(Promise.resolve(PANEL), PLAIN);
  assert.equal(cleared.mock.callCount(), 1);
  assert.match(sections(shown), /PANEL\s*WIDGETS/);
});

test("a slow panel holds the widgets for one second, then comes on its own", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let shown: ReactNode = "WAITING";
  const inTime = panelInTime(new Promise<never>(() => {}), PLAIN).then((node) => {
    shown = node;
  });
  t.mock.timers.tick(PANEL_WAIT_MS - 1);
  await Promise.resolve();
  assert.equal(shown, "WAITING");
  t.mock.timers.tick(1);
  await inTime;
  const text = sections(shown);
  assert.match(text, /WIDGETS/);
  assert.doesNotMatch(text, /PANEL|Loading page/);
});

test("a slow panel in the look of the deck keeps the room of the deck: nothing moves when it comes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const late = async (look: Promise<CardLook>, panel: Promise<ReactElement>) => {
    const inTime = panelInTime(panel, look);
    await Promise.resolve();
    t.mock.timers.tick(PANEL_WAIT_MS);
    return render(createElement("div", null, await inTime));
  };
  const never = new Promise<never>(() => {});
  const room = "data-late";
  assert.ok((await late(Promise.resolve("deck"), never)).includes(room));
  assert.ok(!(await late(Promise.resolve("plain"), never)).includes(room));
  // A look that is as late as the panel holds nothing.
  assert.ok(!(await late(never, never)).includes(room));
  assert.ok(!(await late(Promise.reject(new Error("no flag")), never)).includes(room));
});

test("a refresh that is in time keeps the deck of a page whose first read was late", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const deck = Promise.resolve<CardLook>("deck");
  const inTime = await panelInTime(Promise.resolve(PANEL), deck);
  const waiting = panelInTime(new Promise<never>(() => {}), deck);
  await Promise.resolve();
  t.mock.timers.tick(PANEL_WAIT_MS);
  const late = await waiting;
  // React keeps the state of the panel only when the same component is around it.
  assert.ok(inTime && inTime.type === late?.type);
  const html = render(createElement("div", null, inTime));
  assert.match(html, /PANEL/);
  assert.ok(!html.includes("data-late"), "it keeps no room: the panel is there");
  assert.equal(await panelInTime(Promise.resolve(null), deck), null, "no agent for this person");
});

test("a panel that fails does not hold the widgets: it says so in its place", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const failed = readPanel(PROJECT_ID, () => Promise.reject(new Error("no database")));
  const text = sections(await panelInTime(failed, PLAIN));
  assert.match(text, /could not be read.*WIDGETS/);
});

test("the Overview page reads only the layout before its frame; the sections await the rest", () => {
  const page = readFileSync(
    join(import.meta.dirname, "../../../components/console/home/focused/FocusedOverviewPage.tsx"),
    "utf8",
  );
  const start = page.indexOf("export async function FocusedOverviewPage");
  const body = page.slice(start, page.indexOf("return (", start));
  assert.deepEqual(body.match(/\bawait\b[^;]*/g), ["await layoutRead"]);
  for (const name of ["StatusSection", "BodySection", "ContextSection", "WidgetSection"])
    assert.match(page, new RegExp(`<Suspense[^>]*fallback=[\\s\\S]{0,200}?<${name}\\b`), name);
  // On top of the grid, or above it, the widgets wait for the agent's panel, for a limited time.
  assert.match(page, /inGrid && !leads \? [\s\S]{0,90}? : \(?\s*panelInTime\(agentPanel, look\)/);
  assert.match(page, /const \[agent, [^\]]*\] = await Promise\.all\(\[\s*agentBlock,/);
  // Each widget calls its own reads, never the whole Overview's.
  assert.doesNotMatch(page, /loadFocusedOverview/);
});

test("the page's reads are cached per request by plain keys, the shared ones too", () => {
  const reads = readFileSync(join(import.meta.dirname, "overview-page-reads.ts"), "utf8");
  for (const name of [
    "Base",
    "Metrics",
    "Topology",
    "Health",
    "Attention",
    "Alerts",
    "Dashboards",
    "Context",
  ])
    assert.match(reads, new RegExp(`export const getOverview${name} = perRequest\\(`), name);
  // A section's read is keyed by the project id and the window only.
  assert.match(reads, /return cache\(async \(projectId: string, window: OverviewWindow\) =>/);
  // Metrics, Needs attention and the Health score share these: one read each per request.
  assert.match(reads, /const tracesFor = cache\(/);
  assert.match(reads, /const healthFor = cache\(/);
  assert.match(reads, /export const requestNow = cache\(/);
});

const SNAPSHOT = { layout: DEFAULT_LAYOUT, revision: "0.0", undo: null };
const SAVED = async () => ({ ok: true as const, changed: null, ...SNAPSHOT });
const ACTIONS: LayoutActions = {
  save: SAVED,
  undo: SAVED,
  restore: SAVED,
  history: async () => ({ ok: true, entries: [], snapshot: SNAPSHOT }),
  dashboardWidgets: async () => ({ ok: true, dashboards: [] }),
};
/** A layout without widgets: the grid offers Edit in its empty state, where editable. */
const EMPTY = DEFAULT_LAYOUT.map((widget) => ({ ...widget, removed: true }));

/** The streamed Overview with nothing loaded but the layout: what its empty grid offers. */
function emptyGrid(telemetry: boolean | Promise<boolean>): string {
  return render(
    createElement(OverviewFrame, {
      project: PROJECT,
      initial: { layout: EMPTY, revision: "0.0", undo: null },
      layoutActions: ACTIONS,
      telemetry,
      status: null,
      body: createElement(OverviewGrid, { bodies: LOADING, items: {} }),
    }),
    { pathname: `/project/${PROJECT_ID}` },
  );
}

test("the Overview offers no Edit until it knows the project has telemetry, and none without", () => {
  const edit = /id="overview-edit/;
  assert.match(emptyGrid(true), /The Overview has no widgets/);
  assert.match(emptyGrid(true), edit, "with telemetry the empty grid offers Edit");
  assert.doesNotMatch(emptyGrid(new Promise<boolean>(() => {})), edit, "none while it loads");
  assert.doesNotMatch(emptyGrid(Promise.resolve(false)), edit, "none while a false one lands");
  assert.doesNotMatch(emptyGrid(false), edit, "none without telemetry");
});

test("loaded without telemetry, the Overview's header offers no Edit", () => {
  const data = {
    project: PROJECT,
    root: `/project/${PROJECT_ID}`,
    window: 7,
    rangeParam: "7d",
    lastEventAt: null,
    telemetryRead: true,
    hasTelemetry: false,
    tracesSeen: "none",
    layout: DEFAULT_LAYOUT,
  } as unknown as FocusedOverviewData;
  const html = render(
    createElement(FocusedOverviewView, {
      data,
      now: new Date(AT),
      linked: true,
      saved: { revision: "0.0", undo: null },
      layoutActions: ACTIONS,
    }),
    { pathname: `/project/${PROJECT_ID}` },
  );
  assert.match(visibleText(html), /No data yet/);
  assert.doesNotMatch(html, /id="overview-edit/);
});
