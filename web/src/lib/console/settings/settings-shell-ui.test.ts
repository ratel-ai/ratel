// biome-ignore-all lint/correctness/noChildrenProp: a `.ts` test builds elements with createElement.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsFrame, SettingsNavSkeleton } from "@/components/console/settings/SettingsFrame";
import { SettingsNav, SettingsPanelHeading } from "@/components/console/settings/SettingsShell";
import { ConsoleLocationProvider } from "@/components/console/shell/console-location";
import { projectSettingsTabs } from "./tabs";
import { renderWithRouter } from "./test-support";

/** The settings layouts frame every section in `SettingsFrame`: the list, then one panel. */

const sections = projectSettingsTabs("p1");
const page = createElement("p", null, "the page body");

function render(pathname: string) {
  return renderWithRouter(
    createElement(ConsoleLocationProvider, {
      pathname,
      projectId: "p1",
      children: createElement(SettingsFrame, {
        nav: createElement(SettingsNav, { sections, label: "Project settings" }),
        heading: createElement(SettingsPanelHeading, {
          sections: projectSettingsTabs("", { privacy: true }),
        }),
        children: page,
      }),
    }),
    { pathname },
  );
}

test("the sections are a vertical nav and the page sits in one panel", () => {
  const html = render("/project/p1/settings/api-keys");
  assert.match(html, /<nav aria-label="Project settings" class="[^"]*lg:flex-col/);
  assert.equal(html.match(/aria-current="page"/g)?.length, 1);
  assert.match(html, /<a aria-current="page"[^>]*href="\/project\/p1\/settings\/api-keys"/);
  assert.match(html, /<h2 id="settings-panel-title"[^>]*>API keys<\/h2>/);
  assert.match(html, /aria-labelledby="settings-panel-title"/);
  assert.match(html, /The keys that send traces and SDK events to this project\./);
  assert.match(html, /the page body/);
  assert.match(html, /\[&amp;_\[data-help-extra\]\]:hidden/, "the frame keeps one line of help");
  assert.equal(
    html.match(/<svg/g)?.length,
    sections.length + 1,
    "an icon per section and one in the panel",
  );
});

test("the panel names a section the reader's list does not have yet, from the address", () => {
  const html = render("/project/p1/settings/privacy");
  assert.match(html, /<h2 id="settings-panel-title"[^>]*>Privacy<\/h2>/);
});

test("outside the shell the panel names no section, and the page still renders", () => {
  const html = renderToStaticMarkup(
    createElement(SettingsFrame, {
      nav: null,
      heading: createElement(SettingsPanelHeading, { sections }),
      children: page,
    }),
  );
  assert.doesNotMatch(html, /<h2/);
  assert.match(html, /the page body/);
});

test("the list's fallback holds every reader's labels in place, not yet links", () => {
  const html = renderToStaticMarkup(
    createElement(SettingsNavSkeleton, {
      labels: ["General", "API keys"],
      label: "Project settings",
    }),
  );
  assert.match(html, /role="status"/);
  assert.match(html, />General</);
  assert.match(html, />API keys</);
  assert.doesNotMatch(html, /<a /);
  assert.doesNotMatch(html, /<h1/, "the layout draws the header, not the fallback");
});
