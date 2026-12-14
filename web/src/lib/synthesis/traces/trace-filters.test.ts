import assert from "node:assert/strict";
import { test } from "node:test";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { traceFacetsQuery, traceFilterCondition } from "./trace-filters";

/** RAT-2217: the Release and Commit filters of the Traces list, as SQL. */

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const WINDOW = {
  since: new Date("2026-11-02T00:00:00.000Z"),
  until: new Date("2026-11-03T00:00:00.000Z"),
};
const dialect = new PgDialect();
const query = (sql: SQL) => dialect.sqlToQuery(sql);
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

test("a commit filter keeps the traces whose trace_commits row has one of the shas, by its primary key", () => {
  const condition = traceFilterCondition(PROJECT_ID, { commits: [SHA_A, ` ${SHA_B} `, SHA_A] });
  assert.ok(condition);
  const { sql, params } = query(condition);
  assert.match(
    sql.replace(/\s+/g, " "),
    /exists \(select 1 from trace_commits c where c\.project_id = s\.project_id and c\.trace_id = s\.trace_id and c\.sha = any\(array\[\$1, \$2\]::text\[\]\)\)/,
  );
  assert.deepEqual(params, [SHA_A, SHA_B]);
});

test("no commit, or only blank ones, filters nothing", () => {
  assert.equal(traceFilterCondition(PROJECT_ID, { commits: [] }), null);
  assert.equal(traceFilterCondition(PROJECT_ID, { commits: [" "] }), null);
});

test("a commit filter combines with the other filters, and in a further clause", () => {
  const condition = traceFilterCondition(PROJECT_ID, {
    models: ["gpt-4o"],
    and: [{ commits: [SHA_A] }],
  });
  assert.ok(condition);
  const { sql } = query(condition);
  assert.match(sql, /s\.models && /);
  assert.match(sql, / and exists \(select 1 from trace_commits c/);
});

test("a release is the property filter it always was", () => {
  const condition = traceFilterCondition(PROJECT_ID, { properties: { release: ["3.11.0"] } });
  assert.ok(condition);
  const { sql, params } = query(condition);
  assert.match(sql, /s\.properties @> jsonb_build_object\(\$1::text, \$2::text\)/);
  assert.deepEqual(params, ["release", "3.11.0"]);
});

test("the facet query reads releases and commits, newest first, only when asked", () => {
  const plain = query(traceFacetsQuery(PROJECT_ID, WINDOW, 10)).sql;
  assert.doesNotMatch(plain, /trace_commits|'release'|'commit'/);

  const { sql } = query(traceFacetsQuery(PROJECT_ID, WINDOW, 10, { releases: true }));
  const text = sql.replace(/\s+/g, " ");
  assert.match(text, /s\.properties ->> 'release' as release/);
  assert.match(
    text,
    /select 'release' as facet, w\.release as value, null::text as label, count\(\*\)::int as count, max\(w\.started_at\) as latest from w where w\.release is not null group by w\.release/,
  );
  assert.match(
    text,
    /select 'commit', c\.sha, max\(c\.ref\), count\(\*\)::int, max\(w\.started_at\) from w join trace_commits c on c\.project_id = \$\d+ and c\.trace_id = w\.trace_id group by c\.sha/,
  );
  assert.match(text, /partition by facet order by latest desc/);
  assert.doesNotMatch(text, /otel_spans/);
});
