import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StatRow, valueKind } from "../src/components/stat-row";

const ratel = readFileSync(new URL("../src/ratel.css", import.meta.url), "utf8");
const brand = readFileSync(new URL("../../brand/src/theme.css", import.meta.url), "utf8");

test("--font-pixel is the brand's Geist Pixel Square, with no mono override", () => {
  assert.match(brand, /--font-pixel: "Geist Pixel Square"/);
  assert.doesNotMatch(ratel, /--font-pixel:/);
});

test("a numeral is the pixel face at 28 px, 40 px for the large one", () => {
  const rule = /\.numeral,\s*\.numeral-lg \{[^}]*\}/.exec(ratel)?.[0] ?? "";
  assert.match(rule, /font-family: var\(--font-pixel\)/);
  assert.match(rule, /font-size: 28px/);
  assert.match(
    /\.numeral-lg \{[^}]*\}/.exec(ratel.slice(ratel.indexOf(rule) + rule.length))?.[0] ?? "",
    /font-size: 40px/,
  );
});

test("eyebrows stay on the mono face", () => {
  const eyebrow = /\.eyebrow \{[^}]*\}/.exec(ratel)?.[0] ?? "";
  assert.match(eyebrow, /font-family: var\(--font-mono\)/);
});

test("a figure is a numeral; words where a number would be stay quiet text", () => {
  assert.equal(valueKind("308"), "figure");
  assert.equal(valueKind("$312.40"), "figure");
  assert.equal(valueKind(42), "figure");
  assert.equal(valueKind("Not measured"), "words");
  assert.equal(valueKind(createElement("span", null, "search_docs")), "node");
  const html = renderToStaticMarkup(
    createElement(StatRow, {
      stats: [
        { label: "Runs read", value: "308" },
        { label: "Cost saved", value: "Not measured", hint: "per month" },
      ],
    }),
  );
  assert.equal(valueKind("1.8 s"), "figure");
  assert.equal(valueKind("v2 model"), "words");
  assert.match(html, /<span class="min-w-0 truncate numeral text-fg">308<\/span>/);
  assert.match(
    html,
    /<span class="min-w-0 truncate text-base leading-8 text-fg-subtle">Not measured<\/span>/,
  );
});
