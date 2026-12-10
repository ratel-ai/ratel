import assert from "node:assert/strict";
import { test } from "node:test";
import { storable, storableRow } from "./storable";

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
