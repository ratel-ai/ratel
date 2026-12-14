import assert from "node:assert/strict";
import { test } from "node:test";
import { pageThrough, parseJsonAttr } from "./clickhouse-reads";

test("pageThrough reads pages until the filter kept the limit", async () => {
  const rows = Array.from({ length: 1000 }, (_, i) => i);
  const offsets: number[] = [];
  const kept = await pageThrough(
    async (offset, size) => {
      offsets.push(offset);
      return rows.slice(offset, offset + size);
    },
    async (page) => page.filter((n) => n % 3 === 0),
    150,
  );
  assert.deepEqual(kept, rows.filter((n) => n % 3 === 0).slice(0, 150));
  assert.deepEqual(offsets, [0, 200, 400]);
});

test("pageThrough stops at a short page, and reads nothing for no limit", async () => {
  let reads = 0;
  const fetch = async (offset: number) => {
    reads++;
    return offset === 0 ? [1, 2, 3] : [];
  };
  assert.deepEqual(await pageThrough(fetch, async (page) => page, 10), [1, 2, 3]);
  assert.equal(reads, 1);
  assert.deepEqual(await pageThrough(fetch, async (page) => page, 0), []);
  assert.equal(reads, 1);
});

test("a JSON attribute reads as Postgres' -> gives it", () => {
  assert.equal(parseJsonAttr(""), null);
  assert.equal(parseJsonAttr("null"), null);
  assert.equal(parseJsonAttr('"text"'), "text");
  assert.deepEqual(parseJsonAttr('{"id":7}'), { id: 7 });
});
