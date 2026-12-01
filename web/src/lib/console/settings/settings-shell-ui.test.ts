// biome-ignore-all lint/correctness/noChildrenProp: a `.ts` test builds elements with createElement.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { SettingsShell } from "@/components/console/settings/SettingsShell";
import { projectSettingsTabs } from "./tabs";
import { renderWithRouter } from "./test-support";

/** The settings layouts render their sections in `SettingsShell`. */

const sections = projectSettingsTabs("p1");
const page = createElement("p", null, "the page body");

function render(pathname: string) {
  return renderWithRouter(
    createElement(SettingsShell, {
      sections,
      label: "Project settings",
      children: page,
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
  assert.match(html, /The keys that send traces and SDK events to this project\./);
  assert.match(html, /the page body/);
  assert.match(html, /\[&amp;_\[data-help-extra\]\]:hidden/, "the shell keeps one line of help");
  assert.equal(
    html.match(/<svg/g)?.length,
    sections.length + 1,
    "an icon per section and one in the panel",
  );
});
