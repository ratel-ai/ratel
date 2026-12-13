import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { galleryEnabled } from "./gate";

test("the gallery opens on a development server", () => {
  assert.equal(galleryEnabled({ nodeEnv: "development", experimentalFeatures: false }), true);
  assert.equal(galleryEnabled({ nodeEnv: "test", experimentalFeatures: false }), true);
});

test("a production build hides the gallery unless experimental features are on", () => {
  assert.equal(galleryEnabled({ nodeEnv: "production", experimentalFeatures: false }), false);
  assert.equal(galleryEnabled({ nodeEnv: "production", experimentalFeatures: true }), true);
});

test("each component group has its own file, so tasks edit one each", () => {
  const files = readdirSync(dirname(fileURLToPath(import.meta.url)));
  for (const group of ["controls", "tables", "numbers", "overlays", "chrome"]) {
    assert.ok(files.includes(`${group}.tsx`), `${group}.tsx`);
  }
});
