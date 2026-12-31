import assert from "node:assert/strict";
import { test } from "node:test";
import { compileRql } from "../compile";
import {
  clickHouseErrorKind,
  clickHouseParams,
  decodeClickHouseRow,
  printClickHouse,
} from "../domain/dialect/clickhouse";
import { executeCompiled, type RqlCompiled } from "../domain/run";
import { RqlQueryError } from "../ports/executor";
import { createRqlGate, createRqlPlaces } from "../run";

/**
 * The seam and the ClickHouse printer without a server: the compile result carries the checked
 * query, the runner hands it to the executor, the printer binds each value as a typed parameter,
 * and an `RqlQueryError` maps to the RQL codes. The rows on a server are in
 * `clickhouse-printer.integration.test.ts`.
 */

const NOW = new Date("2026-11-25T12:00:00.000Z");

async function compiled(text: string): Promise<RqlCompiled> {
  const result = await compileRql(text, {
    now: NOW,
    content: "allowed",
    filter: { models: ["gpt-4o"] },
  });
  assert.ok(result.ok, JSON.stringify(result));
  return result;
}

test("the compile result carries the checked query", async () => {
  const result = await compiled("select count(*) from traces");
  assert.equal(result.query.select.table.name, "traces");
  assert.deepEqual(result.query.filter, { models: ["gpt-4o"] });
  assert.equal(result.query.window.to.toISOString(), NOW.toISOString());
});

test("each value is a typed parameter, the window first and the LIMIT its own", async () => {
  const result = await compiled(
    "select service_name, count(*) from traces where started_at > '2026-11-25' and cost_usd > 0.5 and has_error = true group by service_name limit 10",
  );
  const printed = printClickHouse(result.query, 11);
  assert.match(
    printed.sql,
    /"started_at" >= \{p1:DateTime64\(3, 'UTC'\)\} and "started_at" < \{p2:DateTime64\(3, 'UTC'\)\}/,
  );
  assert.match(printed.sql, /has\("models", \{p3:String\}\)/);
  assert.match(printed.sql, /\{p\d+:Float64\}/);
  assert.match(printed.sql, /\{p\d+:Bool\}/);
  assert.ok(printed.sql.endsWith(`limit {p${printed.limitParam + 1}:Int64}`), printed.sql);
  assert.equal(printed.params[printed.limitParam], 11);
  assert.equal(printed.params[0], "2026-11-24 12:00:00.000");
  assert.equal(printed.params[1], "2026-11-25 12:00:00.000");
  assert.deepEqual(Object.keys(clickHouseParams(printed.params)).slice(0, 3), ["p1", "p2", "p3"]);
  // No text of the query reaches the SQL.
  assert.ok(!printed.sql.includes("0.5") && !printed.sql.includes("gpt-4o"), printed.sql);
});

test("the null order is always printed, as Postgres sorts", async () => {
  const result = await compiled("select user_id from traces order by user_id desc, trace_id");
  const { sql } = printClickHouse(result.query, 101);
  assert.match(sql, /order by "user_id" desc nulls first, "trace_id" asc nulls last/);
});

test("a ClickHouse row reads as a row of a result", () => {
  assert.deepEqual(
    decodeClickHouseRow(
      ["2026-11-25 01:00:00.000", 'j["a","b"]', `s{"k":"x`, "12", null],
      [
        { type: "timestamp" },
        { type: "text_list" },
        { type: "attributes" },
        { type: "integer" },
        { type: "text" },
      ],
    ),
    ["2026-11-25T01:00:00.000Z", ["a", "b"], `{"k":"x`, "12", null],
  );
});

test("ClickHouse error codes map to the RQL kinds", () => {
  assert.equal(clickHouseErrorKind({ code: "159" }), "timeout");
  assert.equal(clickHouseErrorKind({ code: "394" }), "timeout");
  assert.equal(clickHouseErrorKind({ code: "497" }), "permission");
  assert.equal(clickHouseErrorKind({ code: "164" }), "read_only");
  assert.equal(clickHouseErrorKind({ code: "62" }), "failed");
  assert.equal(clickHouseErrorKind(new Error("x")), "failed");
});

for (const [kind, code] of [
  ["timeout", "rql_timeout"],
  ["permission", "rql_permission_denied"],
  ["read_only", "rql_read_only"],
  ["failed", "rql_query_failed"],
] as const)
  test(`the runner hands the checked query over and maps an RqlQueryError ${kind}`, async () => {
    const query = await compiled("select count(*) from traces");
    let seen: unknown;
    const result = await executeCompiled(query, {
      projectId: "p",
      organizationId: "o",
      executor: {
        async execute(run) {
          seen = { query: run.query, columns: run.columns, limit: run.limit };
          throw new RqlQueryError(kind, "refused");
        },
      },
      gate: createRqlGate(1),
      places: createRqlPlaces({ total: 2, perOrganization: 1, alertsPerOrganization: 1 }),
      timeoutMs: 1000,
    });
    assert.deepEqual(seen, { query: query.query, columns: query.columns, limit: query.limit + 1 });
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.error.code, code);
  });
