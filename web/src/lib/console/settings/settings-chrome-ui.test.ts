// biome-ignore-all lint/correctness/noChildrenProp: a `.ts` test builds elements with createElement.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { SettingsChrome } from "@/components/console/settings/SettingsChrome";
import { projectSettingsTabs } from "./tabs";
import { renderWithRouter } from "./test-support";

/** The settings layouts choose their frame in `SettingsChrome`: the shell with the flag on. */

const sections = projectSettingsTabs("p1", { repositories: true });
const page = createElement("p", null, "the page body");

function render(shell: boolean, pathname: string) {
  return renderWithRouter(
    createElement(SettingsChrome, {
      shell,
      sections,
      label: "Project settings",
      children: page,
    }),
    { pathname },
  );
}

test("with the flag on, the sections are a vertical nav and the page sits in one panel", () => {
  const html = render(true, "/project/p1/settings/api-keys");
  assert.match(html, /<nav aria-label="Project settings" class="[^"]*lg:flex-col/);
  assert.equal(html.match(/aria-current="page"/g)?.length, 1);
  assert.match(html, /<a aria-current="page"[^>]*href="\/project\/p1\/settings\/api-keys"/);
  assert.match(html, /<h2 id="settings-panel-title"[^>]*>API keys<\/h2>/);
  assert.match(html, /The keys that send traces and SDK events to this project\./);
  assert.match(html, /the page body/);
  assert.match(html, /\[&amp;_\[data-help-extra\]\]:hidden/, "the shell keeps one line of help");
  assert.equal(
    html.match(/<svg/g)?.length,
    sections.length + 1,
    "an icon per section and one in the panel",
  );
});

test("with the flag off, the tabbed frame renders as before, with no panel", () => {
  const html = render(false, "/project/p1/settings/api-keys");
  assert.match(html, /<h1[^>]*>Settings<\/h1>/);
  // The tab row is one selection scope: a clicked tab takes the selection while its page loads.
  assert.match(
    html,
    /<nav aria-label="Project settings" class="group\/selection flex items-center gap-1/,
  );
  assert.doesNotMatch(html, /settings-panel-title/);
  assert.doesNotMatch(html, /<svg/, "no section icons in the tabs");
  assert.doesNotMatch(html, /SDK events to this project/, "no section description in the tabs");
  assert.doesNotMatch(html, /data-help-extra\]\]:hidden/, "the tabs keep every line of help");
  assert.match(html, /the page body/);
});
