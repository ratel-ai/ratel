import assert from "node:assert/strict";
import { test } from "node:test";
import { applyEdits, diffLines } from "./edit";

const BASE = "You help customers.\nNever refund twice.\nBe brief.";

test("an edit replaces text that occurs exactly once", () => {
  assert.deepEqual(
    applyEdits(BASE, [
      { find: "Be brief.", replace: "Be brief. Check the order's refunds first." },
    ]),
    {
      ok: true,
      text: "You help customers.\nNever refund twice.\nBe brief. Check the order's refunds first.",
    },
  );
});

test("an edit whose text is missing, repeated or empty, or that changes nothing, is refused", () => {
  assert.equal(applyEdits(BASE, [{ find: "absent", replace: "x" }]).ok, false);
  assert.equal(applyEdits("a a", [{ find: "a", replace: "b" }]).ok, false);
  assert.equal(applyEdits(BASE, [{ find: "", replace: "x" }]).ok, false);
  assert.equal(applyEdits(BASE, [{ find: "Be brief.", replace: "Be brief." }]).ok, false);
  assert.equal(applyEdits(BASE, []).ok, false);
});

test("two edits of the same text are refused: each edit must be its own place", () => {
  const result = applyEdits(BASE, [
    { find: "Never refund twice.", replace: "Never refund twice!" },
    { find: "refund twice", replace: "pay twice" },
  ]);
  assert.equal(result.ok, false);
});

test("a change that rewrites most of the prompt is not minimal", () => {
  const result = applyEdits(BASE, [{ find: BASE, replace: "Something else entirely." }]);
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.reason : "", /minimal/);
});

test("the line diff rebuilds both texts (property, 500 seeded random pairs)", () => {
  let seed = 7;
  const next = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
  const text = () =>
    Array.from(
      { length: Math.floor(next() * 12) },
      () => ["a", "b", "c", "d", ""][Math.floor(next() * 5)],
    ).join("\n");
  for (let i = 0; i < 500; i++) {
    const before = text();
    const after = text();
    const diff = diffLines(before, after);
    const old = diff.filter((row) => row.type !== "add").map((row) => row.text);
    const now = diff.filter((row) => row.type !== "del").map((row) => row.text);
    assert.equal(old.join("\n"), before);
    assert.equal(now.join("\n"), after);
  }
});

test("the line diff marks only what changed", () => {
  assert.deepEqual(diffLines("a\nb\nc", "a\nB\nc"), [
    { type: "same", text: "a" },
    { type: "del", text: "b" },
    { type: "add", text: "B" },
    { type: "same", text: "c" },
  ]);
});
