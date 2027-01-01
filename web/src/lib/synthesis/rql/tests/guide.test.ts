import assert from "node:assert/strict";
import { test } from "node:test";
import { querySchema } from "@/lib/contracts/query";
import { compileRql, describeRqlSchema, rqlGuide, SAFE_ATTRIBUTE_KEYS } from "../compile";
import { RQL_FUNCTIONS, RQL_TABLES } from "../domain/catalog";

const NOW = new Date("2026-11-25T12:00:00.000Z");
const guide = rqlGuide(NOW);

/** The columns that the guide gives for a table, as a reader of it sees them. */
function guideColumns(table: string): { name: string; type: string }[] {
  const line = guide.split("\n").find((each) => each.startsWith(`- ${table}(`));
  assert.ok(line, table);
  return line
    .slice(line.indexOf("(") + 1, line.indexOf(")"))
    .split(", ")
    .map((column) => {
      const [name, type = "text"] = column.split(" ");
      return { name, type };
    });
}

test("the guide has each table of the catalog, each column and its type, and no other", () => {
  const tables = guide.split("\n").flatMap((line) => /^- (\w+)\(/.exec(line)?.[1] ?? []);
  assert.deepEqual(
    tables,
    RQL_TABLES.map((table) => table.name),
  );
  for (const table of describeRqlSchema().tables) {
    assert.deepEqual(
      guideColumns(table.name),
      table.columns.map(({ name, type }) => ({ name, type })),
      table.name,
    );
  }
});

test("the guide has each value that a column can hold, as the catalog describes it", () => {
  for (const table of RQL_TABLES) {
    for (const column of table.columns) {
      for (const value of column.values ?? []) {
        assert.ok(column.description.includes(value), `${table.name}.${column.name}: ${value}`);
        assert.ok(guide.includes(`'${value}'`), `${table.name}.${column.name}: ${value}`);
      }
    }
  }
  assert.match(guide, /events\.type is 'llm_call', 'tool_call', 'search', 'agent_run' or 'other'/);
});

test("the guide has the signature of each function", () => {
  for (const fn of RQL_FUNCTIONS) assert.ok(guide.includes(fn.signature), fn.name);
});

test("each query in the guide compiles", async () => {
  const queries = guide.split("\n").flatMap((line) => /^select .*/.exec(line)?.[0] ?? []);
  assert.ok(queries.length >= 3);
  for (const query of queries) {
    const result = await compileRql(query, { now: NOW, content: "withheld" });
    assert.ok(result.ok, `${query}: ${result.ok ? "" : result.error.message}`);
  }
});

test("the query object that the guide gives for query_monitoring is a correct one", () => {
  const [, object] = /query_monitoring[^{]*(\{.*?\})/.exec(guide) ?? [];
  assert.ok(object);
  const query = querySchema.parse(JSON.parse(object));
  assert.equal(query.kind, "sql");
});

test("what the guide says that RQL does not have is refused", async () => {
  for (const [name, query] of [
    ["JOIN", "select e.name from events e join traces t on e.trace_id = t.trace_id"],
    ["UNION", "select trace_id from traces union select trace_id from events"],
    ["WITH", "with t as (select trace_id from traces) select trace_id from t"],
    ["CASE", "select case when has_error then 1 else 0 end from traces"],
    ["INTERVAL", "select interval 1 day from traces"],
    ["cast", "select cast(cost_usd as int) from traces"],
    ["now()", "select trace_id from traces where started_at > now()"],
  ]) {
    assert.ok(guide.includes(name), name);
    assert.equal((await compileRql(query, { now: NOW, content: "withheld" })).ok, false, query);
  }
});

test("the guide gives the time now, so that a reader can give a window", () => {
  assert.ok(guide.includes("The time now is 2026-11-25T12:00:00Z."));
});

test("the guide gives the time column of each table with one", () => {
  assert.ok(
    guide.includes(
      "The time of a row: events.started_at, traces.started_at, scores.trace_started_at, prompts.occurred_at, tool_calls.occurred_at.",
    ),
  );
});

test("the guide is correct for a caller with no content access", async () => {
  const keys = [...guide.matchAll(/attributes\['([^']+)'\]/g)]
    .map(([, key]) => key)
    .filter((key) => key !== "key");
  assert.ok(keys.length >= 2);
  for (const key of keys) assert.ok(SAFE_ATTRIBUTE_KEYS.includes(key), key);
  // It says what RQL refuses such a caller.
  assert.match(guide, /With no content access, .*safeAttributeKeys.*select \*/);
  for (const text of ["select * from events", "select attributes['app.own'] from events"]) {
    const result = await compileRql(text, { now: NOW, content: "withheld" });
    assert.equal(result.ok ? "ok" : result.error.code, "no_content_access", text);
  }
});

test("the guide is a small part of the full description", () => {
  assert.ok(guide.length < JSON.stringify(describeRqlSchema()).length / 5, `${guide.length}`);
});
