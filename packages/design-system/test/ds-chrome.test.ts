// biome-ignore-all lint/correctness/noChildrenProp: the runner only picks up `.ts`, so components are built
// with createElement, and required `children` props have to be passed in props to typecheck.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { type Column, DataTable } from "../src/components/data-table";
import { PageBody, PageHeader } from "../src/components/page-header";
import { FLOATING_SURFACE } from "../src/components/popover";

const css = readFileSync(new URL("../src/ratel.css", import.meta.url), "utf8");

type Row = { name: string; runs: number };
const COLUMNS: Column<Row>[] = [
  { id: "name", header: "Task", cell: (row) => row.name },
  { id: "runs", header: "Runs", align: "right", cell: (row) => row.runs },
];

test("a table is its own framed object: a band header, 40 px rows, 16 px at its edges", () => {
  const html = renderToStaticMarkup(
    createElement(DataTable<Row>, {
      caption: "Tasks",
      columns: COLUMNS,
      rows: [
        { name: "list_projects", runs: 218 },
        { name: "notify_team", runs: 72 },
      ],
      rowKey: (row) => row.name,
    }),
  );
  assert.match(html, /data-slot="data-table" class="[^"]*rounded-lg border border-line bg-raised/);
  assert.match(html, /<th[^>]*class="[^"]*h-9[^"]*bg-band[^"]*first:pl-4 last:pr-4/);
  assert.equal(
    html.match(/<td class="h-10 [^"]*first:pl-4 last:pr-4/g)?.length,
    4,
    "every cell is 40 px tall, 16 px from the frame",
  );
  assert.match(html, /<td class="[^"]*text-right tabular-nums[^"]*">218</, "numbers sit right");
  assert.match(html, /max-xl:overflow-x-auto/, "below 1280 px the table scrolls inside itself");
  const css = readFileSync(new URL("../src/ratel.css", import.meta.url), "utf8");
  assert.match(
    css,
    /:is\(\.bg-raised, \.bg-overlay, \[data-slot="panel"\], \[role="dialog"\]\) \[data-slot="data-table"\] \{\s*border-width: 0;/,
    "inside another surface it loses its frame",
  );
});

test("the page header is a 48 px bar with a 16 px title and 14 px crumbs", () => {
  const html = renderToStaticMarkup(
    createElement(PageHeader, { title: "Run 8f3a", crumbs: [{ label: "Traces", href: "/t" }] }),
  );
  assert.match(html, /min-h-12/);
  assert.match(html, /<h1 class="[^"]*text-base font-semibold/);
  assert.match(html, /<a[^>]*class="[^"]*text-sm[^"]*"[^>]*>Traces<\/a>/);
});

test("a page body leaves 24 px under the header and room for the agent pill at the bottom", () => {
  const html = renderToStaticMarkup(createElement(PageBody, { children: "body" }));
  assert.match(html, /pt-6 pb-24/);
});

test("menus, popovers and dialogs float by shadow, with no border of their own", () => {
  assert.match(FLOATING_SURFACE, /rounded-xl/);
  assert.match(FLOATING_SURFACE, /shadow-overlay/);
  assert.doesNotMatch(FLOATING_SURFACE, /\bborder\b/);
});

test("a dialog opens in 180 ms with no blur, a card in 220 ms", () => {
  const dialogIn = /@keyframes dialog-in \{[\s\S]*?\n\}/.exec(css)?.[0] ?? "";
  assert.doesNotMatch(dialogIn, /blur/);
  assert.match(css, /animation: dialog-in 0\.18s/);
  assert.match(css, /animation: card-in 0\.22s/);
});

test("every lucide icon draws one 1.15 px stroke", () => {
  assert.match(
    css,
    /vector-effect: non-scaling-stroke;\s*stroke-width: var\(--icon-stroke, 1\.15px\);/,
  );
});

test("an icon alone in a button is 16 px, beside a label 14 px", async () => {
  const { buttonVariants } = await import("../src/components/button-variants");
  const { cn } = await import("../src/cn");
  assert.match(cn(buttonVariants({ size: "icon" })), /\[&_svg:not\(\[class\*='size-'\]\)\]:size-4/);
  assert.doesNotMatch(cn(buttonVariants({ size: "icon" })), /:size-3\.5/);
  assert.match(cn(buttonVariants({ size: "md" })), /:size-3\.5/);
});
