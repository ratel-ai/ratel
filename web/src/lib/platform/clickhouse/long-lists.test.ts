import assert from "node:assert/strict";
import { test } from "node:test";
import { longListsInBody } from "./long-lists";

const ids = (n: number) => Array.from({ length: n }, (_, i) => i.toString(16).padStart(32, "0"));

test("a short list stays a parameter: the statement is unchanged", () => {
  const statement = { query: "SELECT 1 IN {ids:Array(String)}", query_params: { ids: ids(1_000) } };
  assert.equal(longListsInBody(statement), statement);
});

test("a long list goes in the text with every special character as a byte code, and the other parameters stay", () => {
  const hostile = ["'); DROP TABLE spans; --", "$& \\ {other:String}", ...ids(3_000)];
  const { query, query_params, clickhouse_settings } = longListsInBody({
    query: "SELECT {other:String}, 'a' IN {ids:Array(String)}, 'b' IN {ids:Array(String)}",
    query_params: { ids: hostile, other: "x" },
    clickhouse_settings: { join_use_nulls: 1 },
  });
  assert.deepEqual(query_params, { other: "x" });
  const lists = [...query.matchAll(/IN \[([^\]]*)\]/g)].map(([, list = ""]) => list);
  assert.equal(lists.length, 2);
  for (const list of lists) {
    // Nothing but letters, digits, `_ : . -`, byte codes, and the quotes and commas of the list.
    assert.match(list, /^'(?:[\w:.-]|\\x[0-9a-f]{2})*'(?:,'(?:[\w:.-]|\\x[0-9a-f]{2})*')*$/);
    assert.equal(list.split(",").length, hostile.length);
  }
  assert.ok(query.startsWith("SELECT {other:String}, 'a' IN ['\\x27"));
  assert.equal(clickhouse_settings?.join_use_nulls, 1);
  const size = (clickhouse_settings as Record<string, unknown>).max_query_size;
  assert.ok(Number(size) > query.length);
});
