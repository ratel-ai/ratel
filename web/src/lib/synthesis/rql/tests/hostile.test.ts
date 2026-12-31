import assert from "node:assert/strict";
import { test } from "node:test";
import { compileRql } from "../compile";
import { printed } from "./test-support";

const NOW = new Date("2026-11-25T12:00:00.000Z");

/** The words the printer writes. Anything else in the SQL came from somewhere else. */
const COMPILER_WORDS = new Set(
  (
    "select distinct as from where and or not group by having order asc desc nulls first last limit " +
    "is null true false between in like ilike count sum avg min max coalesce if ifNull isNull has " +
    "countIf array join arrayDistinct left on fromUnixTimestamp64Milli toInt64 floor " +
    "toUnixTimestamp64Milli toDateTime64 toFloat64 DateTime64 UTC String Int64 Float64 Bool " +
    "quantileExactInclusiveOrNull mapContains NULL"
  ).split(" "),
);

/**
 * The ClickHouse SQL less every token the printer writes: catalog names in double quotes, typed
 * placeholders, numbers of its own, its words and its punctuation. A query whose text reached the
 * SQL leaves a residue.
 */
function residue(sql: string): string {
  return sql
    .replace(/\{p\d+:[A-Za-z0-9]+(?:\(3, 'UTC'\))?\}/g, " ")
    .replace(/"[a-z_][a-z0-9_]*"/g, " ")
    .replace(/'UTC'/g, " ")
    .replace(/\b\d+(?:\.\d+)?\b/g, " ")
    .replace(/\b[a-z]+OrNull\b/g, " ")
    .replace(/[A-Za-z_][A-Za-z0-9_]*/g, (word) => (COMPILER_WORDS.has(word) ? " " : word))
    .replace(/[(),.*=<>+\-/@[\]:]/g, " ")
    .trim();
}

/**
 * The library lexer reads `--`, `'`, a backslash, a nested `/*` and a non-ASCII character in a
 * block comment unlike Postgres. The database never reads the query text, so that changes no safety.
 * The guard refuses a `$` there. The test keeps them out of the block comment, and keeps them in
 * the literals.
 */
const blockComment = (value: string) => value.replace(/\/\*|\*\/|--|'|\\|\$|[^\x20-\x7e]/g, "");

const HOSTILE = [
  "x'; drop table otel_spans; --",
  "'; select pg_sleep(10); --",
  "$$; delete from trace_scores; $$",
  "/* comment */ ' or 1=1 --",
  "\\'; reset role; --",
  'a" or "1"="1',
  "\u202e; grant all on rql.events to public",
  "x' || (select current_setting('rql.project_id')) || '",
];

test("hostile literals are parameters, and no text of the query reaches the SQL", async () => {
  for (const value of HOSTILE) {
    const literal = `'${value.replaceAll("'", "''")}'`;
    const text = `select name, attributes[${literal}] as a /* ${blockComment(value)} */ from events -- ${value.replaceAll("\n", "")}
      where name = ${literal} or model like ${literal} or model in (${literal}, 'b') or attributes[${literal}] = ${literal}
      order by a desc limit 10`;
    const result = await compileRql(text, { now: NOW, content: "allowed" });
    if (!result.ok) assert.fail(`${value}: ${result.error.code} ${result.error.message}`);
    const { sql, params } = printed(result);
    assert.equal(residue(sql), "", `${value}\n${sql}`);
    assert.ok(params.includes(value), value);
    assert.ok(!sql.includes(value));
    assert.ok(!sql.includes("--") && !sql.includes("/*") && !sql.includes(";"));
  }
});

test("hostile literals in rate, coalesce and each are parameters too", async () => {
  for (const value of HOSTILE) {
    const literal = `'${value.replaceAll("'", "''")}'`;
    const text = `select each(models) as model, rate(service_name = ${literal}), coalesce(environment, ${literal}) as env, coalesce(sum(cost_usd), 0)
      from traces where each(models) in (${literal}, 'b') and coalesce(service_name, ${literal}) != ${literal}
      group by model, env having rate(contains(tools, ${literal})) >= 0`;
    const result = await compileRql(text, {
      now: NOW,
      content: "allowed",
      filter: { models: [value] },
    });
    if (!result.ok) assert.fail(`${value}: ${result.error.code} ${result.error.message}`);
    const { sql, params } = printed(result);
    assert.equal(residue(sql), "", `${value}\n${sql}`);
    assert.ok(params.includes(value), value);
    assert.ok(!sql.includes(value));
  }
});

test("each query the docs give compiles to SQL with no residue", async () => {
  const queries = [
    "select time_bucket('1 hour', started_at) as hour, p95(duration_ms), count(*) from traces where contains(models, 'gpt-4o') group by hour order by hour",
    "select scorer, avg(value), count_distinct(trace_id) from scores where passed is false group by scorer having count(*) > 3",
    "select session_id, cost_usd from sessions where trace_count between 2 and 50 order by cost_usd desc nulls last limit 20",
    "select user_id, percentile(total_duration_ms, 0.5) from users group by user_id",
    "select -input_tokens, not has_error, started_at from traces where started_at >= '2026-11-25T00:00:00Z'",
    "select each(models) as model, rate(coalesce(root_error, has_error)) from traces group by model",
    "select time_bucket('1 day', occurred_at) as day, coalesce(sum(context_tokens), 0) from prompts group by day",
  ];
  for (const text of queries) {
    const result = await compileRql(text, { now: NOW, content: "allowed" });
    if (!result.ok) assert.fail(`${text}: ${result.error.message}`);
    const { sql } = printed(result);
    assert.equal(residue(sql), "", sql);
  }
});

test("a quoted identifier is a name to check, never text for the SQL", async () => {
  const result = await compileRql('select "name; drop table x" from events', {
    now: NOW,
    content: "allowed",
  });
  assert.ok(!result.ok && result.error.code === "unknown_column");
  const unknownTable = await compileRql('select name from "events; drop table x"', {
    now: NOW,
    content: "allowed",
  });
  assert.ok(!unknownTable.ok && unknownTable.error.code === "unknown_table");
});

test("an alias is a name of the result, never text for the SQL", async () => {
  const result = await compileRql('select name as "x"" from pg_shadow --" from events', {
    now: NOW,
    content: "allowed",
  });
  assert.ok(result.ok);
  assert.equal(residue(printed(result).sql), "");
  assert.equal(result.columns.length, 1);
});
