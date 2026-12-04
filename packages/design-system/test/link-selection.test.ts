// biome-ignore-all lint/correctness/noChildrenProp: the runner only picks up `.ts`, so components are built
// with createElement, and required `children` props have to be passed in props to typecheck.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "tailwindcss";
import { cn } from "../src/cn";
import {
  LINK_PENDING_ATTRIBUTE,
  SELECTION_BRANCH,
  SELECTION_SCOPE,
  selectionLink,
  selectionMark,
} from "../src/components/link-selection";
import { TabNav, TabNavSkeleton } from "../src/components/tabs";

const words = (classes: string) => classes.split(/\s+/).filter(Boolean);
const keyed = (classes: string) => words(classes).filter((c) => c.includes("data-link-pending"));

/** Every class string the module hands out, current or not, for each mark and scope. */
const ALL = [
  selectionLink(false),
  selectionLink(true),
  ...(["icon", "dot"] as const).flatMap((kind) =>
    (["link", "branch"] as const).flatMap((within) => [
      selectionMark(kind, false, within),
      selectionMark(kind, true, within),
    ]),
  ),
];

test("a link that is not current takes the selected surface while it is pending, and nothing else", () => {
  const classes = words(selectionLink(false));
  assert.ok(classes.includes("has-[[data-link-pending]]:bg-selected"));
  assert.ok(classes.includes("has-[[data-link-pending]]:text-fg"));
  assert.ok(
    !classes.some((c) => c.includes("not-has")),
    "a link that is not current has nothing to let go of",
  );
});

test("the current link lets go of the selection while another link in its scope is pending", () => {
  const classes = words(selectionLink(true));
  assert.ok(classes.includes("has-[[data-link-pending]]:bg-selected"), "it can still be clicked");
  assert.ok(
    classes.includes(
      "group-has-[[data-link-pending]]/selection:not-has-[[data-link-pending]]:bg-transparent",
    ),
  );
  assert.ok(
    classes.includes(
      "group-has-[[data-link-pending]]/selection:not-has-[[data-link-pending]]:text-fg-muted",
    ),
  );
});

test("a mark lights on its own link, and the current one dims only for a pending link elsewhere", () => {
  assert.deepEqual(words(selectionMark("icon", false)), [
    "group-has-[[data-link-pending]]/link:text-accent-glyph",
  ]);
  assert.deepEqual(words(selectionMark("dot", true)), [
    "group-has-[[data-link-pending]]/link:bg-accent-mark",
    "group-has-[[data-link-pending]]/selection:group-not-has-[[data-link-pending]]/link:bg-line-strong",
  ]);
});

test("a rail group's mark stays lit while one of its own sub-pages is the one loading", () => {
  assert.deepEqual(words(selectionMark("icon", true, "branch")), [
    "group-has-[[data-link-pending]]/branch:text-accent-glyph",
    "group-has-[[data-link-pending]]/selection:group-not-has-[[data-link-pending]]/branch:text-fg-subtle",
  ]);
});

test("every class keys on the marker LinkPending sets, inside a scope a nav can declare", () => {
  const groups = new Set([SELECTION_SCOPE, SELECTION_BRANCH, "group/link"]);
  for (const classes of ALL) {
    for (const c of keyed(classes)) {
      assert.ok(c.includes(`[[${LINK_PENDING_ATTRIBUTE}]]`), `${c} keys on another attribute`);
      for (const [, name] of c.matchAll(/\/(\w+):/g)) {
        assert.ok(groups.has(`group/${name}`), `${c} names a group no element declares`);
      }
    }
  }
  assert.ok(words(selectionLink(false)).includes("group/link"), "each link is its own group");
});

test("the design system's cn keeps every pending class beside the link's own", () => {
  const own = "group flex text-fg-muted hover:bg-hover bg-selected text-fg";
  for (const current of [false, true]) {
    const merged = words(cn(own, selectionLink(current), selectionMark("icon", current)));
    for (const c of [...words(selectionLink(current)), ...words(selectionMark("icon", current))]) {
      assert.ok(merged.includes(c), `cn dropped ${c}`);
    }
    assert.ok(merged.includes("group"), "the unnamed group the hover styles use survives");
  }
});

/** A theme block's own custom properties: `--name: value;` lines between `selector {` and `}`. */
function block(css: string, selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `styles.css has no ${selector} block`);
  const body = css.slice(start, css.indexOf("\n}", start));
  return new Map([...body.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map(([, k, v]) => [k, v]));
}

test("every color the selection uses is a semantic token, set for dark and for light", () => {
  const css = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../src/styles.css"),
    "utf8",
  );
  const theme = block(css, "@theme inline");
  const dark = block(css, ":root");
  const light = block(css, '[data-theme="light"]');
  const colors = new Set(
    ALL.flatMap(keyed)
      .map((c) => c.slice(c.lastIndexOf(":") + 1))
      .filter((utility) => utility !== "bg-transparent"),
  );
  assert.ok(colors.has("text-accent-glyph"), "the pending icon is the rail's own mark color");
  assert.ok(colors.has("bg-accent-mark"), "the pending dot is the rail's own mark color");
  for (const utility of colors) {
    const [kind, ...rest] = utility.split("-");
    const name = rest.join("-");
    // Tailwind reads a text color from --text-color-* before --color-*.
    const value =
      (kind === "text" ? theme.get(`--text-color-${name}`) : undefined) ??
      theme.get(`--color-${name}`);
    assert.ok(value, `${utility} is not a design-system token`);
    const ds = value.match(/^var\((--ds-[\w-]+)\)$/)?.[1];
    assert.ok(ds, `${utility} reads ${value}, not a --ds-* variable`);
    assert.ok(dark.has(ds), `${utility}: ${ds} is not set for dark`);
    assert.ok(light.has(ds), `${utility}: ${ds} is not set for light`);
  }
});

test("Tailwind turns each class into a rule scoped to the marker", async () => {
  const theme = [
    "selected",
    "fg",
    "fg-muted",
    "fg-subtle",
    "accent-mark",
    "accent-glyph",
    "line-strong",
  ].map((name) => `--color-${name}: red;`);
  const compiler = await compile(`@theme { ${theme.join(" ")} } @tailwind utilities;`);
  const candidates = [...new Set(ALL.flatMap(keyed))];
  const css = compiler.build(candidates);
  for (const c of candidates) {
    const escaped = c.replace(/[^\w-]/g, (ch) => `\\${ch}`);
    const rule = css.split("}").find((block) => block.includes(`.${escaped}`));
    assert.ok(rule, `${c} generates no CSS`);
    assert.ok(rule.includes(":has(:is([data-link-pending]))"), `${c} is not keyed on the marker`);
    if (c.includes("not-has")) {
      assert.ok(
        rule.includes(":where(.group\\/selection):has(:is([data-link-pending]))"),
        `${c} lets go without a pending link in the scope`,
      );
      assert.ok(
        rule.includes(":not(:has(:is([data-link-pending])))"),
        `${c} lets go of the pending link itself`,
      );
    }
  }
});

test("TabNavSkeleton draws the tab row with the labels, the active one selected, no links", () => {
  const html = renderToStaticMarkup(
    createElement(TabNavSkeleton, {
      labels: ["Misses", "Descriptions"],
      active: 1,
      label: "Quality",
    }),
  );
  assert.match(html, /^<nav aria-label="Quality"/);
  assert.ok(!html.includes("<a"), "not links yet");
  const tabs = [...html.matchAll(/<span class="([^"]*)">([^<]*)<\/span>/g)];
  assert.deepEqual(
    tabs.map(([, , text]) => text),
    ["Misses", "Descriptions"],
  );
  assert.ok(!tabs[0]?.[1]?.includes("bg-selected"));
  assert.ok(tabs[1]?.[1]?.includes("bg-selected"));
});

test("TabNav: every tab can take the selection, only the shown page is current, an empty count takes no gap", () => {
  const html = renderToStaticMarkup(
    createElement(PathnameContext.Provider, {
      value: "/p/quality/misses",
      children: createElement(TabNav, {
        label: "Quality",
        tabs: [
          { href: "/p/quality/misses", label: "Misses", meta: null },
          { href: "/p/quality/descriptions", label: "Descriptions", meta: 3 },
        ],
      }),
    }),
  );
  assert.ok(html.includes(`class="${SELECTION_SCOPE} `), "the nav is the selection's scope");
  const links = [...html.matchAll(/<a ([^>]*)>(.*?)<\/a>/g)];
  assert.equal(links.length, 2);
  const [misses, descriptions] = links.map(([, attributes = "", body = ""]) => ({
    attributes,
    body,
  }));
  assert.ok(misses?.attributes.includes('aria-current="page"'));
  assert.ok(!descriptions?.attributes.includes("aria-current"), "not current until its page lands");
  for (const c of words(selectionLink(true))) assert.ok(misses?.attributes.includes(c));
  for (const c of words(selectionLink(false))) assert.ok(descriptions?.attributes.includes(c));
  assert.ok(!descriptions?.attributes.includes("not-has"), "only the current tab lets go");
  assert.match(misses?.body ?? "", /<span class="[^"]*empty:hidden[^"]*"><\/span>/);
  assert.match(descriptions?.body ?? "", />3<\/span>/);
  assert.ok(!html.includes(`${LINK_PENDING_ATTRIBUTE}=""`), "no marker until a click");
});
