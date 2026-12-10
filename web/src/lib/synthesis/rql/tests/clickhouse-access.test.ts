import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { renderClickHouseSql } from "@/lib/platform/clickhouse/migrate";
import { RQL_CLICKHOUSE_TABLES, rqlAccessStatements, rqlProjectKey } from "../clickhouse/access";

/**
 * The access statements of the user of RQL without a server: each one names its cluster where
 * ClickHouse takes it, the password reaches only the user's statements, and the key the executor
 * sends is the one the policy computes. `clickhouse-isolation.integration.test.ts` runs them.
 */

const NAMES = { rqlDatabase: "rql", telemetryDatabase: "ratel", user: "ratel_rql" };

test("on a cluster each access statement runs ON CLUSTER", () => {
  for (const statement of rqlAccessStatements(NAMES, "pw")) {
    const sql = renderClickHouseSql(statement, "main");
    assert.match(sql, /ON CLUSTER `main`/, sql);
    assert.ok(!sql.includes("{on_cluster}"), sql);
  }
});

test("without a cluster no statement names one", () => {
  for (const statement of rqlAccessStatements(NAMES, "pw")) {
    assert.ok(!renderClickHouseSql(statement).includes("CLUSTER"), statement);
  }
});

test("one row policy per table the views read, and the password only in the user's statements", () => {
  const statements = rqlAccessStatements(NAMES, "s3cret'pw");
  const policies = statements.filter((sql) => sql.startsWith("CREATE ROW POLICY"));
  assert.equal(policies.length, RQL_CLICKHOUSE_TABLES.length);
  for (const sql of statements) {
    if (sql.includes("s3cret")) assert.match(sql, /^(CREATE|ALTER) USER /, sql);
  }
  assert.ok(
    statements.some((sql) => sql.includes("'s3cret\\'pw'")),
    "the quote is escaped",
  );
});

test("the project key is the hash the policy computes", () => {
  const policy = rqlAccessStatements(NAMES, "pw").find((sql) =>
    sql.startsWith("CREATE ROW POLICY"),
  );
  const secret = /concat\('([0-9a-f]{64}):'/.exec(policy ?? "")?.[1];
  assert.ok(secret, policy);
  const project = "11111111-1111-4111-8111-111111111111";
  assert.equal(
    rqlProjectKey("pw", project),
    createHash("sha256").update(`${secret}:${project}`).digest("hex"),
  );
  assert.notEqual(rqlProjectKey("pw", project), rqlProjectKey("other", project));
});
