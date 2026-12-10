import assert from "node:assert/strict";
import { test } from "node:test";
import { readable } from "@/lib/ingest/pii/readable";

test("plain ASCII with no escape is read as it is", () => {
  assert.equal(readable("ana@example.com, card 4111 1111 1111 1111"), null);
  assert.equal(readable("C:\\\\path"), null);
  // Text that NFKC leaves as it is, and no escape.
  assert.equal(readable("日本語 é ü"), null);
});

test("each character of the view maps back to the raw characters it came from", () => {
  const raw = "a\\u0040b ４２ \\ud83d\\ude00!";
  const view = readable(raw);
  assert.ok(view);
  assert.equal(view.text, "a@b 42 😀!");
  // `@` came from the six characters of its escape.
  assert.deepEqual(view.raw(1, 2), [1, 7]);
  assert.equal(raw.slice(...view.raw(0, 3)), "a\\u0040b");
  // Each full-width digit is one raw character.
  assert.equal(raw.slice(...view.raw(4, 6)), "４２");
  // The emoji is two UTF-16 units in the view and twelve raw characters.
  assert.equal(raw.slice(...view.raw(7, 9)), "\\ud83d\\ude00");
  assert.equal(raw.slice(...view.raw(9, 10)), "!");
  // An escaped backslash stays two characters, and the `u` after it is text.
  assert.equal(readable("x\\\\u0040y ４")?.text, "x\\\\u0040y 4");
});
