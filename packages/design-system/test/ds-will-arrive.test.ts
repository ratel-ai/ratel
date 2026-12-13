import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WillArrive } from "../src/components/states";

test("WillArrive shows the list's columns and faint rows, with no number in them", () => {
  const html = renderToStaticMarkup(
    createElement(WillArrive, {
      title: "No alerts yet",
      description: "Pick a metric and a threshold.",
      columns: ["Alert", "State", "Last change"],
      rows: 3,
    }),
  );
  assert.match(html, /data-will-arrive-columns="3"/);
  for (const column of ["Alert", "State", "Last change"])
    assert.match(html, new RegExp(`>${column}<`));
  // The outline is decoration: hidden from screen readers, and no digit in it.
  const outline =
    /<div aria-hidden="true" class="relative">([\s\S]*?)<\/div><div class="flex flex-col items-center/.exec(
      html,
    )?.[1];
  assert.ok(outline, "the outline is aria-hidden");
  assert.doesNotMatch(outline.replace(/<[^>]+>/g, ""), /\d/);
  assert.equal((html.match(/rounded-full bg-chart-track/g) ?? []).length, 9);
  assert.match(html, />No alerts yet</);
});
