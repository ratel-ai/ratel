import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createElement, type ReactNode, Suspense, use } from "react";
import { OverviewFrame } from "@/components/console/home/focused/FocusedOverviewView";
import { OverviewGrid } from "@/components/console/home/focused/OverviewGrid";
import type { WidgetBodies } from "@/components/console/home/focused/widget-bodies";
import { OverviewStatusSkeleton } from "@/components/console/home/OverviewSkeleton";
import {
  DEFAULT_LAYOUT,
  OVERVIEW_WIDGETS,
  placementTitle,
  visibleWidgets,
} from "@/lib/views/overview-layout/domain/layout";
import { PROJECT_ID, render, visibleText } from "@/lib/views/tasks/test-support";

/** The Overview streams: its frame goes out before its data, and each section fills on its own. */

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

test("the Overview page reads only the layout before its frame; the sections await the rest", () => {
  const page = readFileSync(
    join(import.meta.dirname, "../../../components/console/home/focused/FocusedOverviewPage.tsx"),
    "utf8",
  );
  const start = page.indexOf("export async function FocusedOverviewPage");
  const body = page.slice(start, page.indexOf("return (", start));
  assert.deepEqual(body.match(/\bawait\b[^;]*/g), ["await layoutRead"]);
  for (const name of ["StatusSection", "AgentPanelSection", "BodySection", "ContextSection"])
    assert.match(page, new RegExp(`<Suspense[^>]*fallback=[\\s\\S]{0,200}?<${name}\\b`), name);
});
