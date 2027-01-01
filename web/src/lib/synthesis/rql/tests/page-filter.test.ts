import assert from "node:assert/strict";
import { test } from "node:test";
import { compileRql, type RqlPageFilter } from "../compile";
import { printed } from "./test-support";

/**
 * The page filter in the printed SQL: each part on each of the five tables, each value a bound
 * parameter. The rows it keeps on a server are in `clickhouse-printer.integration.test.ts`.
 */

const NOW = new Date("2026-11-25T12:00:00.000Z");
const TABLES = ["events", "traces", "scores", "sessions", "users"] as const;

/** Each part, with the parameters after the window bounds. */
const PARTS: [string, RqlPageFilter, unknown[]][] = [
  ["models", { models: ["gpt-4o", " a'b "] }, ["gpt-4o", "a'b"]],
  ["tools", { tools: ["search"] }, ["search"]],
  ["services", { services: ["api", "worker"] }, ["api", "worker"]],
  ["environments", { environments: ["prod"] }, ["prod"]],
  ["agents", { agents: ["planner"] }, ["planner"]],
  ["mcpServers", { mcpServers: ["orders"] }, ["orders"]],
  ["status failed", { status: "failed" }, []],
  ["status ok", { status: "ok" }, []],
  ["minCostUsd", { minCostUsd: 0.5 }, [0.5]],
  ["minTokens", { minTokens: 100 }, [100]],
  ["and clauses", { environments: ["prod"], and: [{ environments: ["dev"] }] }, ["prod", "dev"]],
];

for (const table of TABLES)
  for (const [part, filter, values] of PARTS)
    test(`page filter ${part} on ${table}`, async () => {
      const result = await compileRql(`select count(*) from ${table}`, {
        now: NOW,
        content: "allowed",
        filter,
      });
      assert.ok(result.ok, JSON.stringify(result));
      const plain = await compileRql(`select count(*) from ${table}`, {
        now: NOW,
        content: "allowed",
      });
      assert.ok(plain.ok);
      const print = printed(result);
      assert.notEqual(print.sql, printed(plain).sql, "the filter is in the SQL");
      assert.deepEqual(print.params.slice(2, 2 + values.length), values);
      for (const value of values)
        if (typeof value === "string") assert.ok(!print.sql.includes(value));
    });

test("an empty filter, or one of blanks and zeros, adds nothing", async () => {
  const plain = await compileRql("select count(*) from traces", { now: NOW, content: "allowed" });
  assert.ok(plain.ok);
  for (const filter of [{}, { models: [" "], minCostUsd: 0, minTokens: -1, and: [{}] }]) {
    const result = await compileRql("select count(*) from traces", {
      now: NOW,
      content: "allowed",
      filter,
    });
    assert.ok(result.ok);
    assert.equal(printed(result).sql, printed(plain).sql);
  }
});
