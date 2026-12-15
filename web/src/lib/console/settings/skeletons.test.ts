import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OverviewSkeleton, WidgetSkeleton } from "@/components/console/home/OverviewSkeleton";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { SettingsFrameSkeleton } from "@/components/console/settings/SettingsFrame";
import {
  PROJECT_SETTINGS_TAB_LABELS,
  SettingsSkeleton,
} from "@/components/console/settings/SettingsSkeleton";
import { GRID_GAP_PX, GRID_ROW_PX } from "@/lib/console/grid/layout";
import { ORGANIZATION_SETTINGS_TAB_LABELS } from "@/lib/console/settings/organization-tabs";
import { DEFAULT_LAYOUT, visibleWidgets } from "@/lib/views/overview-layout/domain/layout";

/**
 * The Settings, organization and Overview skeletons draw the page's real header (title,
 * sentence, tab labels) and hold only the data's place, so nothing in the header moves when the
 * page lands (upstream's settings-view and org-view skeleton tests).
 */

const render = (element: ReactElement) => renderToStaticMarkup(element);

test("project settings skeletons announce themselves and mirror their frame", () => {
  const body = render(createElement(SettingsSkeleton, { variant: "general" }));
  assert.match(body, /role="status"/);
  assert.doesNotMatch(body, /data-page="v2"/, "inside the settings layout the header is drawn");
  assert.doesNotMatch(body, /<header/, "inside the settings layout the header is drawn");

  const page = render(createElement(SettingsSkeleton, { variant: "developer", withHeader: true }));
  assert.match(page, /data-page="v2"/, "a full page owns its edges");
  assert.match(page, /<h1[^>]*>Settings<\/h1>/, "the real title, not a placeholder");
  for (const label of ["General", "API keys", "Developer", "Danger zone"]) {
    assert.match(page, new RegExp(`>${label}<`), label);
  }
  assert.match(
    page,
    /<span class="[^"]*bg-selected[^"]*">Developer<\/span>/,
    "its own tab is selected",
  );
  assert.doesNotMatch(page, /<a /, "no tab is a link before the frame knows its project");
});

test("the settings layouts' fallback is the real frame, its tabs not yet links, none selected", () => {
  const frame = render(
    createElement(SettingsFrameSkeleton, { labels: ["General"], label: "Organization settings" }),
  );
  assert.match(frame, /<h1[^>]*>Settings<\/h1>/);
  assert.match(frame, /aria-label="Organization settings"/);
  assert.match(frame, /role="status"/, "the layout's fallback announces itself");
  assert.doesNotMatch(frame, /bg-selected/, "no tab is selected before the frame knows the page");
  assert.doesNotMatch(frame, /<a /);
});

test("the tab labels a settings skeleton draws are the ones every reader gets", () => {
  assert.deepEqual(PROJECT_SETTINGS_TAB_LABELS, [
    "General",
    "API keys",
    "Privacy",
    "Notifications",
    "Developer",
    "Repositories",
    "Danger zone",
  ]);
  assert.deepEqual(ORGANIZATION_SETTINGS_TAB_LABELS, ["General"]);
});

test("organization skeletons announce themselves; full pages own their edges and draw their real header", () => {
  const titles = {
    projects: "Projects",
    members: "Members",
    billing: "Billing",
    integrations: "Integrations",
    mcp: "MCP",
  } as const;
  for (const [variant, title] of Object.entries(titles) as [keyof typeof titles, string][]) {
    const html = render(createElement(OrgSkeleton, { variant }));
    assert.match(html, /role="status"/, variant);
    assert.match(html, /data-page="v2"/, variant);
    assert.match(html, new RegExp(`<h1[^>]*>${title}</h1>`), variant);
  }
  assert.match(
    render(createElement(OrgSkeleton, { variant: "billing" })),
    /<\/span> is on the <span[^>]*><\/span> plan\./,
  );
  for (const variant of ["integrations", "mcp"] as const) {
    assert.match(
      render(createElement(OrgSkeleton, { variant })),
      /Connect Claude, Cursor or any MCP client to every project in <span/,
      variant,
    );
  }
  for (const variant of ["settings", "danger"] as const) {
    const html = render(createElement(OrgSkeleton, { variant, body: true }));
    assert.doesNotMatch(html, /data-page/, variant);
    assert.doesNotMatch(html, /<header/, "under the settings layout, its header is already drawn");
  }
});

test("the Overview skeleton draws the page's header, a placeholder for the project's name", () => {
  const html = render(createElement(OverviewSkeleton));
  assert.match(html, /<header/);
  assert.match(html, /<h1[^>]*><span aria-hidden="true" class="[^"]*animate-pulse/);
});

test("the Overview skeleton's widgets stay inside their cells, as the streamed grid's do", () => {
  const html = render(createElement(OverviewSkeleton));
  const cells = html.split('data-grid-card="').slice(1);
  assert.equal(cells.length, visibleWidgets(DEFAULT_LAYOUT).length);
  const lowest = Math.min(
    ...visibleWidgets(DEFAULT_LAYOUT).map(({ h }) => h * (GRID_ROW_PX + GRID_GAP_PX) - GRID_GAP_PX),
  );
  // A minimum height on a wide screen (unprefixed or lg:) taller than a cell spills over the next.
  for (const [, size] of html.matchAll(/(?<![\w:-])(?:lg:)?min-h-(\d+)/g)) {
    assert.ok(Number(size) * 4 <= lowest, `min-h-${size} is taller than a ${lowest}px cell`);
  }
  // The same placeholder as each card of the streamed grid, so nothing jumps when it swaps in.
  const widget = render(createElement(WidgetSkeleton));
  for (const cell of cells) assert.ok(cell.includes(widget), "the streamed card's placeholder");
});
