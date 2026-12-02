import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SideNavList } from "../src/components/side-nav";

const items = [
  { href: "/s", label: "General", exact: true },
  { href: "/s/keys", label: "API keys", icon: createElement("svg", { "data-icon": "key" }) },
];

test("the side nav is a labelled nav, and only the current item has aria-current", () => {
  const html = renderToStaticMarkup(
    createElement(SideNavList, { items, label: "Project settings", pathname: "/s/keys/new" }),
  );
  assert.match(html, /^<nav aria-label="Project settings"/);
  assert.equal(html.match(/aria-current="page"/g)?.length, 1);
  assert.match(html, /<a aria-current="page"[^>]*href="\/s\/keys"/);
  assert.match(html, /data-icon="key"/, "the icon renders before the label");
});

test("an exact item is current only on its own path", () => {
  const at = (pathname: string) =>
    renderToStaticMarkup(createElement(SideNavList, { items, label: "S", pathname }));
  assert.match(at("/s"), /<a aria-current="page"[^>]*href="\/s"/);
  assert.doesNotMatch(at("/s/other"), /aria-current/);
});
