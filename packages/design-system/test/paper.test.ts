import assert from "node:assert/strict";
import { test } from "node:test";
import { PAPERS, type Paper, paperStyle } from "../src/components/paper";

const TEXT = 4.5;
const MARK = 3;

for (const [name, c] of Object.entries(PAPERS)) {
  test(`each text on ${name} paper has a contrast of 4.5:1`, () => {
    const pairs: [string, string, string][] = [
      ...(["text", "quiet", "success", "warning", "danger", "info"] as const).map(
        (key): [string, string, string] => [key, c[key], c.paper],
      ),
      // A disabled button, and a quiet button under the pointer.
      ["quiet, selected", c.quiet, c.selected],
      ["quiet, hover", c.quiet, c.hover],
      ["text, hover", c.text, c.hover],
      ["button", c.buttonText, c.button],
      ["button, hover", c.buttonText, c.buttonHover],
      ["field", c.fieldText, c.field],
      ["field, placeholder", c.fieldQuiet, c.field],
    ];
    for (const [what, text, ground] of pairs) {
      const ratio = contrast(text, ground);
      assert.ok(ratio >= TEXT, `${what}: ${ratio.toFixed(2)}`);
    }
  });

  test(`the focus ring and the marks on ${name} paper have a contrast of 3:1`, () => {
    // The accent stands on the paper, or on the ink line that a picture draws under it.
    const accent = Math.max(
      contrast(c.accent, c.paper),
      Math.min(contrast(c.accent, c.ink), contrast(c.ink, c.paper)),
    );
    for (const [what, ratio] of [
      ["focus", contrast(c.text, c.paper)],
      ["ink", contrast(c.ink, c.paper)],
      ["mark", contrast(c.mark, c.paper)],
      ["accent", accent],
      // The light stands on the ink: the sides of the hills, and a limit with ink at its two sides.
      ["light", Math.max(contrast(c.light, c.ink), contrast(c.light, c.paper))],
    ] as const) {
      assert.ok(ratio >= MARK, `${what}: ${ratio.toFixed(2)}`);
    }
  });
}

test("a paper has no shadow that takes the focus ring away", () => {
  // Tailwind writes `box-shadow: <ring>, <shadow>`. `none` in a list makes the whole list invalid.
  for (const paper of Object.keys(PAPERS) as Paper[]) {
    for (const [name, value] of Object.entries(paperStyle(paper))) {
      if (name.includes("shadow")) assert.notEqual(value, "none", `${paper}: ${name}`);
    }
  }
});

/** WCAG 2.2 contrast of two `#rrggbb` colors. */
function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const v = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
