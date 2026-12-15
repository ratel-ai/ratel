import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { ch, chRows, param } from "./read-sql";
import { CLICKHOUSE_SKIP, createTestClickHouse, type TestClickHouse } from "./test-support";

/**
 * A project can have tens of thousands of traces that its plan left out of the analysis, and a
 * signal run can place as many: their ids are one list in a read. As a query parameter ClickHouse
 * refuses it ("Field value too long").
 */

const skip = CLICKHOUSE_SKIP;
const PROJECT = "11111111-1111-4111-8111-111111111111";
let server: TestClickHouse;

before(async () => {
  if (!skip) server = await createTestClickHouse();
});
after(async () => {
  if (!skip) await server.drop();
});

const idsOf = (n: number) => Array.from({ length: n }, (_, i) => i.toString(16).padStart(32, "0"));

for (const size of [3_000, 100_000]) {
  test(`a read takes a list of ${size} ids`, { skip }, async () => {
    const ids = [...idsOf(size), 'it\'s \\ "quoted" é'];
    const list = param(ids, "Array(String)");
    const [row] = await chRows<{ n: number; kept: number; odd: boolean }>(
      server.client,
      ch`SELECT toInt64(countIf(id IN ${list})) AS n, toInt64(countIf(id NOT IN ${list})) AS kept,
          ${'it\'s \\ "quoted" é'} IN ${list} AS odd
        FROM (SELECT leftPad(lower(hex(toUInt32(number))), 32, '0') AS id FROM numbers(${size + 5}))`,
    );
    assert.deepEqual({ n: row?.n, kept: row?.kept }, { n: size, kept: 5 });
    assert.equal(Boolean(row?.odd), true);
  });
}

test("a write that names its rows by a long list runs", { skip }, async () => {
  await server.client.command({
    query: `INSERT INTO traces SELECT * FROM traces FINAL
      WHERE project_id = {projectId:String} AND trace_id IN {keys:Array(String)}`,
    query_params: { projectId: PROJECT, keys: idsOf(50_000) },
  });
});
