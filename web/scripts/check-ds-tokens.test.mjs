import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { findDsViolations, scanSource, scanStyles, scanTree } from "./check-ds-tokens.mjs";

describe("findDsViolations", () => {
  it("accepts semantic tokens", () => {
    assert.deepEqual(
      findDsViolations("bg-app text-fg-muted border-line hover:bg-accent text-xs"),
      [],
    );
  });

  it("flags the legacy palette, raw colors and arbitrary colors once each", () => {
    assert.deepEqual(findDsViolations("bg-canvas text-cream"), ["legacy"]);
    assert.deepEqual(findDsViolations("bg-zinc-800 text-white"), ["raw"]);
    assert.deepEqual(findDsViolations("border-[#333] md:text-[rgb(1,2,3)]"), ["raw"]);
    assert.deepEqual(findDsViolations("!bg-forest-600 bg-red-500"), ["legacy", "raw"]);
  });

  it("flags text under 12px and uppercase tracked labels", () => {
    assert.deepEqual(findDsViolations("text-[11px]"), ["small"]);
    assert.deepEqual(findDsViolations("text-[12px]"), []);
    assert.deepEqual(findDsViolations("uppercase tracking-wide text-xs"), ["eyebrow"]);
    assert.deepEqual(findDsViolations("uppercase text-xs"), []);
  });

  it("strips variants and the important mark before matching", () => {
    assert.deepEqual(findDsViolations("data-[state=open]:bg-forest hover:!text-cream-dim"), [
      "legacy",
    ]);
  });
});

describe("scanSource", () => {
  it("reports each literal's violations with its line", () => {
    const src = [
      'const a = cn("bg-app", "text-cream");',
      "const b = `uppercase tracking-wide`;",
      "const c = 'text-fg';",
    ].join("\n");
    assert.deepEqual(scanSource(src), [
      { line: 1, kind: "legacy" },
      { line: 2, kind: "eyebrow" },
    ]);
  });
});

describe("scanTree", () => {
  /** A throwaway src tree: `{ "rel/path.tsx": "source" }`. */
  function tree(files) {
    const root = mkdtempSync(join(tmpdir(), "ds-tokens-"));
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    }
    return root;
  }

  it("holds every folder to the raw and arbitrary color rules", () => {
    const root = tree({
      "components/console/traces/A.tsx": 'const a = "bg-zinc-800";',
      "app/error.tsx": 'const a = "border-[#c4431f]";',
      "lib/synthesis/traces/b.ts": 'const b = "text-white";',
    });
    assert.deepEqual(
      scanTree(root)
        .map((h) => `${h.path}:${h.kind}`)
        .sort(),
      ["app/error.tsx:raw", "components/console/traces/A.tsx:raw", "lib/synthesis/traces/b.ts:raw"],
    );
  });

  it("keeps the legacy, size and eyebrow rules to the scoped folders", () => {
    const root = tree({
      "components/console/traces/A.tsx":
        'const a = "text-cream text-[10px] uppercase tracking-wide";',
      "components/shell/B.tsx": 'const b = "text-cream";',
    });
    assert.deepEqual(scanTree(root), [{ path: "components/shell/B.tsx", line: 1, kind: "legacy" }]);
  });

  it("leaves the print reports out", () => {
    const root = tree({
      "components/console/health/report/A.tsx": 'const a = "text-white";',
      "components/console/quality/report/B.tsx": 'const b = "bg-[#fff]";',
      "app/(report)/c/page.tsx": 'const c = "text-black";',
    });
    assert.deepEqual(scanTree(root), []);
  });

  it("is clean on the current tree", () => {
    assert.deepEqual(scanTree(), []);
  });

  it("refuses a shadow token of `none`: it takes the focus ring away", () => {
    const css = [
      ":root {",
      "  --ds-shadow-card: none;",
      "  --ds-shadow-x: 0 0 #0000;",
      "  box-shadow: none;",
      "}",
    ];
    assert.deepEqual(scanStyles(css.join("\n")), [{ line: 2, kind: "shadow" }]);
    assert.deepEqual(scanStyles(), []);
  });
});
