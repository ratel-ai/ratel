import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DotMeter } from "../src/components/dot-matrix";

/** Lit cells of a rendered meter. */
function lit(value: number, cells = 10): number {
  const html = renderToStaticMarkup(createElement(DotMeter, { value, cells, label: "Share" }));
  return (html.match(/bg-current/g) ?? []).length;
}

test("the meter is full only at 100% and empty only at 0% (FCI-48: 95% must not look like 100%)", () => {
  assert.equal(lit(0), 0);
  assert.equal(lit(0.01), 1, "1% lights one cell, so a little never reads as nothing");
  assert.equal(lit(0.95), 9, "95% leaves one cell out");
  assert.equal(lit(0.99), 9, "99% leaves one cell out");
  assert.equal(lit(1), 10);
  // The same with the default 20 cells.
  assert.equal(lit(0.99, 20), 19);
  assert.equal(lit(0.01, 20), 1);
});
