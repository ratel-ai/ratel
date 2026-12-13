import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Avatar } from "@/components/console/shell/AccountMenu";
import { MAIN_CLASS_NAME, mobileTitle } from "@/components/console/shell/AppFrame";
import { commandPaletteUsed, commandSearchLabel } from "@/components/console/shell/CommandMenu";
import { ShellSkeleton } from "@/components/console/shell/ShellSkeleton";
import { RailView, railLandmark } from "@/components/console/shell/Sidebar";
import { RailPlaceholder } from "@/components/console/shell/SidebarParts";
import { activeNavItemId, consoleNav } from "@/lib/console/navigation";
import { railShape } from "@/lib/console/shell-view";
import { railAttributes } from "@/lib/console/sidebar-cookie";

/** The console shell as upstream's (components/shell, app/(app)/layout.tsx at 5f4cb8e0). */

const APP = join(dirname(fileURLToPath(import.meta.url)), "../../app/(console)");

test("choosing in ⌘K reports command_palette_used as upstream's CommandMenu", () => {
  assert.deepEqual(commandPaletteUsed({ href: "/project/p/traces" }, "trac", 2, "keyboard"), {
    destination: "/project/p/traces",
    query_length: 4,
    result_position: 2,
    trigger: "keyboard",
  });
  assert.deepEqual(
    commandPaletteUsed({ id: "shortcuts", href: "", run: () => {} }, "", 0, "pointer"),
    { destination: "action:shortcuts", query_length: 0, result_position: 0, trigger: "pointer" },
  );
});

test("⌘K says what it searches: upstream's pages and actions with the edition's switcher, pages and projects in open source", () => {
  assert.equal(commandSearchLabel(true), "Search pages and actions");
  assert.equal(commandSearchLabel(false), "Search pages and projects");
});

test("the organization rail's landmark is Organization, a project's Project", () => {
  assert.equal(railLandmark(true), "Project");
  assert.equal(railLandmark(false), "Organization");
});

test("the mobile bar falls back to the edition's product name", () => {
  assert.equal(mobileTitle(undefined, null, "Ratel"), "Ratel");
  assert.equal(mobileTitle(undefined, null, "Ratel"), "Ratel");
  assert.equal(mobileTitle(undefined, "Acme", "Ratel"), "Acme");
  assert.equal(mobileTitle({ name: "Bot" }, "Acme", "Ratel"), "Bot");
});

test("main becomes a flex column around a design-system page, so Page fills the viewport", () => {
  for (const name of [
    "has-[>[data-page]]:flex",
    "has-[>[data-page]]:flex-col",
    "has-[>[data-page]]:p-0",
  ]) {
    assert.ok(MAIN_CLASS_NAME.split(" ").includes(name), name);
  }
});

test("the avatar shows the profile photo when there is one, else the initials", () => {
  const photo = renderToStaticMarkup(
    createElement(Avatar, { name: "Ada Lovelace", imageUrl: "https://img.example/ada.png" }),
  );
  assert.match(photo, /<img[^>]+src="https:\/\/img.example\/ada.png"/);
  assert.match(photo, /alt=""/);
  const initials = renderToStaticMarkup(
    createElement(Avatar, { name: "Ada Lovelace", imageUrl: null }),
  );
  assert.doesNotMatch(initials, /<img/);
  assert.match(initials, />AL</);
});

test("a hard load draws the shell skeleton while the shell resolves", () => {
  const html = renderToStaticMarkup(createElement(ShellSkeleton));
  assert.match(html, /aria-hidden="true"/);
  assert.match(html, /w-60/, "the rail at its expanded width");
  const layout = readFileSync(join(APP, "layout.tsx"), "utf8");
  assert.match(layout, /<Suspense fallback={<ShellSkeleton \/>}>/);
});

test("the shell skeleton draws the rail as the shell does: switcher, search, sections, foot", () => {
  const html = renderToStaticMarkup(createElement(ShellSkeleton));
  assert.match(html, /Search…/, "the search box, not a bar");
  assert.match(html, /⌘K/);
  for (const section of ["Monitor", "Insights"]) assert.match(html, new RegExp(`>${section}<`));
  assert.match(html, /border-t border-line p-2/, "the foot");
  // Both widths are drawn; the html's data-rail shows one, and no script is needed.
  assert.match(html, /\[\[data-rail=collapsed\]_&amp;\]:hidden/);
  assert.match(html, /\[\[data-rail=collapsed\]_&amp;\]:w-12/);
  assert.doesNotMatch(html, /<script/);
});

test("the html says the rail is collapsed only when its cookie does", () => {
  const store = (value?: string) => ({
    get: (name: string) =>
      name === "ratel_sidebar_collapsed" && value !== undefined ? { value } : undefined,
  });
  assert.deepEqual(railAttributes(store("1")), { "data-rail": "collapsed" });
  for (const value of ["0", "10", undefined]) assert.deepEqual(railAttributes(store(value)), {});
  const root = readFileSync(join(APP, "../layout.tsx"), "utf8");
  assert.match(root, /\{\.\.\.railAttributes\(cookieStore\)\}/, "the root layout sets it");
});

test("the rail's placeholder has the rail's sections, rows and selection, before the switches", () => {
  const nav = { editionNav: [], organizationNav: [], projectNav: [] };
  for (const pathname of ["/project/p1", "/project/p1/traces", "/org/acme"]) {
    const { list } = railShape(nav, pathname);
    const activeId = activeNavItemId(pathname, list);
    for (const collapsed of [false, true]) {
      const placeholder = renderToStaticMarkup(
        createElement(RailPlaceholder, { list, activeId, collapsed }),
      );
      const rail = renderToStaticMarkup(
        createElement(RailView, { items: list, activeId, inProject: true, collapsed }),
      );
      const rows = (html: string) => html.match(/flex h-8 (?:flex-1 )?items-center/g)?.length;
      const labels = (html: string) => html.match(/px-2 pt-1 pb-1 text-xs[^>]*>[^<]+</g);
      // The selected surface itself, not the variants that move it on click.
      const selected = (html: string) => html.match(/[ "]bg-selected(?=[ "])/g)?.length ?? 0;
      const where = `${pathname}${collapsed ? " collapsed" : ""}`;
      assert.equal(rows(placeholder), rows(rail), `${where}: rows`);
      assert.deepEqual(labels(placeholder), labels(rail), `${where}: section names`);
      assert.equal(selected(placeholder), selected(rail), `${where}: the page shown`);
    }
  }
});

test("with consoleRevamp the rail takes Gian's rows and headings; without it, the old ones", () => {
  const items = consoleNav({ projectId: "p1", additions: [], revamp: true });
  const activeId = activeNavItemId("/project/p1/traces", items);
  const html = (revamp: boolean) =>
    renderToStaticMarkup(
      createElement(RailView, { items, activeId, inProject: true, collapsed: false, revamp }),
    );
  const on = html(true);
  assert.match(
    on,
    /flex h-\[30px\] items-center gap-2\.5 font-medium/,
    "the current row is medium",
  );
  assert.match(on, /class="px-2 pb-1 text-xs text-fg-subtle">Investigate</);
  assert.doesNotMatch(on, /flex h-8 /);
  const off = html(false);
  assert.match(off, /flex h-8 items-center gap-2 font-medium/);
  assert.doesNotMatch(off, /h-\[30px\]/);
});
