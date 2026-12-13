// biome-ignore-all lint/correctness/noChildrenProp: the runner only picks up `.ts`, so components are built
// with createElement, and required `children` props have to be passed in props to typecheck.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Badge } from "../src/components/badge";
import { buttonVariants } from "../src/components/button-variants";
import { Field, Input } from "../src/components/input";

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
const light = css.slice(css.indexOf('[data-theme="light"] {'));
const dark = css.slice(css.indexOf(":root {"), css.indexOf('[data-theme="light"] {'));

test("primary button text clears 12 to 1 in light and 13 to 1 in dark", () => {
  assert.ok(contrast(token(light, "accent-fg"), token(light, "accent")) >= 12);
  assert.ok(contrast(token(dark, "accent-fg"), token(dark, "accent")) >= 13);
});

test("the focus ring is green in both themes", () => {
  for (const theme of [light, dark]) assert.equal(hueFamily(token(theme, "focus")), "green");
});

test("a switch that is on is the same coral in both themes", () => {
  assert.equal(token(light, "switch-on"), token(dark, "switch-on"));
  assert.equal(hueFamily(token(light, "switch-on")), "coral");
});

test("the danger button's text is white in both themes", () => {
  assert.equal(token(light, "on-danger"), "#ffffff");
  assert.equal(token(dark, "on-danger"), "#ffffff");
  assert.match(buttonVariants({ variant: "danger" }), /text-on-danger/);
});

test("buttons press visibly and size their icons at 14 px", () => {
  const classes = buttonVariants({ variant: "primary" });
  assert.match(classes, /active:scale-\[0\.98\]/);
  assert.match(classes, /size-3\.5/);
  assert.doesNotMatch(classes, /disabled:opacity-50/, "disabled is quiet text on gray, not faded");
  assert.match(classes, /\[&:is\(:disabled,\[data-disabled\]\):not\(\[aria-busy\]\)\]:bg-selected/);
});

test("a field sits on the field surface with a green ring and halo, its label in main text", () => {
  const html = renderToStaticMarkup(
    createElement(Field, {
      label: "Project name",
      children: (control) => createElement(Input, control),
    }),
  );
  assert.match(html, /bg-field/);
  assert.match(html, /shadow-control/);
  assert.match(html, /focus-visible:ring-3 focus-visible:ring-focus\/15/);
  assert.match(html, /h-8/, "height stays 32 px");
  assert.match(html, /<label[^>]*class="text-ui font-medium text-fg"/);
});

test("the neutral badge has no frame and badges sit on the text's middle", () => {
  const html = renderToStaticMarkup(createElement(Badge, { children: "Managed" }));
  assert.doesNotMatch(html, /border/);
  assert.match(html, /align-middle/);
});

/** A `--ds-<name>` hex value in one theme's block. */
function token(block: string, name: string): string {
  const value = new RegExp(`--ds-${name}:\\s*(#[0-9a-f]{6})\\b`, "i").exec(block)?.[1];
  assert.ok(value, `--ds-${name} is a hex color`);
  return value.toLowerCase();
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function hueFamily(hex: string): "green" | "coral" | "other" {
  const [r, g, b] = rgb(hex).map((c) => c / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  const hue =
    max === r
      ? 60 * (((g - b) / delta) % 6)
      : max === g
        ? 60 * ((b - r) / delta + 2)
        : 60 * ((r - g) / delta + 4);
  const degrees = (hue + 360) % 360;
  if (degrees >= 100 && degrees <= 180) return "green";
  if (degrees <= 25 || degrees >= 345) return "coral";
  return "other";
}

function rgb(hex: string): number[] {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
}
