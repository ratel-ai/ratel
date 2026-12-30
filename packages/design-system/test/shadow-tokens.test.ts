import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("no shadow token is `none`: it would drop the focus ring that shares its box-shadow list", () => {
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  const shadows = [...css.matchAll(/--ds-shadow-(?!ink)[a-z]+:\s*([^;]+);/g)];
  assert.ok(shadows.length >= 4);
  assert.deepEqual(
    shadows.filter(([, value]) => value?.trim() === "none").map(([line]) => line),
    [],
  );
});
