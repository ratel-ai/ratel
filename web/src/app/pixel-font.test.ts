import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url));
const FONT = "/fonts/geist-pixel-square.woff2";

test("the app serves the brand's own pixel face, byte for byte", () => {
  assert.ok(
    read("../../public/fonts/geist-pixel-square.woff2").equals(
      read("../../../packages/brand/assets/fonts/geist-pixel-square.woff2"),
    ),
  );
});

test("the root layout preloads the pixel face that globals.css declares, so numbers never shift", () => {
  const layout = read("./layout.tsx").toString();
  const css = read("./globals.css").toString();
  assert.match(layout, new RegExp(`PIXEL_FONT = "${FONT}"`));
  assert.match(
    layout,
    /rel="preload"\s+href=\{PIXEL_FONT\}\s+as="font"\s+type="font\/woff2"\s+crossOrigin="anonymous"/,
  );
  const face = /@font-face \{[^}]*Geist Pixel Square[^}]*\}/.exec(css)?.[0] ?? "";
  assert.match(face, new RegExp(`url\\("${FONT}"\\)`));
  assert.match(face, /font-display: optional/);
});

test("the app's face is the only Geist Pixel Square face, so document.fonts finds it loaded", () => {
  const brand = read("../../../packages/brand/src/theme.css").toString();
  assert.doesNotMatch(brand, /^@font-face\s*\{/m);
});
