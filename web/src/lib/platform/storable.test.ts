import assert from "node:assert/strict";
import { test } from "node:test";
import { cutText, storable, storableRow } from "./storable";

const HALF_PAIR = "\ud83d";

test("storable takes a NUL and half of a surrogate pair out of every string and key", () => {
  assert.deepEqual(
    storable({ "k\0": [`a${HALF_PAIR}`, { deep: "b\0c" }], whole: "\ud83d\ude00" }),
    {
      k: ["a\ufffd", { deep: "bc" }],
      whole: "\ud83d\ude00",
    },
  );
});

test("storableRow cleans text at any depth and keeps a date, a buffer and other values as they are", () => {
  const startedAt = new Date("2026-07-29T12:00:00.000Z");
  const body = Buffer.from("raw\0bytes");

  const row = storableRow({
    name: "agent\0.run",
    startedAt,
    body,
    durationMs: 1_000,
    parentSpanId: null,
    truncated: false,
    missing: undefined,
    attributes: { [`key${HALF_PAIR}`]: { list: [`cut ${HALF_PAIR}`, 3, null] } },
  });

  assert.equal(row.name, "agent.run");
  assert.equal(row.startedAt, startedAt);
  assert.equal(row.body, body);
  assert.equal(row.durationMs, 1_000);
  assert.equal(row.parentSpanId, null);
  assert.equal(row.truncated, false);
  assert.equal("missing" in row, true);
  assert.deepEqual(row.attributes, { "key\ufffd": { list: ["cut \ufffd", 3, null] } });
});

test("storableRow returns the same objects when nothing needs a change", () => {
  const attributes = { prompt: "hello \ud83d\ude00", list: ["a", { b: 1 }] };
  const row = { name: "agent.run", attributes };

  const stored = storableRow(row);

  assert.equal(stored, row);
  assert.equal(stored.attributes, attributes);
});

test("cutText keeps a text within the limit, and cuts a longer one before the character at the limit", () => {
  assert.equal(cutText("hello", 5), "hello");
  assert.equal(cutText("hello world", 5), "hello");
  // An emoji is two code units: a cut between them would leave half of the pair.
  assert.equal(cutText("abcd😀", 5), "abcd");
  assert.equal(cutText("abc😀", 5), "abc😀");
  // "e" and a combining accent, a flag and a family of joined emoji are each one character.
  assert.equal(cutText("abce\u0301", 4), "abc");
  assert.equal(cutText("ab🇮🇹", 3), "ab");
  assert.equal(cutText("a👨\u200d👩\u200d👧b", 4), "a");
  // A cut is never longer than the limit, and never holds half of a pair.
  for (let max = 0; max <= 12; max++) {
    const cut = cutText("ab😀e\u0301🇮🇹👨\u200d👩", max);
    assert.ok(cut.length <= max && cut.isWellFormed(), `max ${max}: ${cut}`);
  }
});

test("cutText cuts one character longer than the limit between its code points", () => {
  // A letter with many combining marks is one character: a cut before it would leave nothing.
  assert.equal(cutText(`e${"\u0301".repeat(10)}`, 4), "e\u0301\u0301\u0301");
  assert.equal(cutText("👨\u200d👩\u200d👧", 4), "👨\u200d");
  assert.equal(cutText("👨\u200d👩\u200d👧", 1), "");
});
