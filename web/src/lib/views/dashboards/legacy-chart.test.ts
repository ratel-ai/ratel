import assert from "node:assert/strict";
import { test } from "node:test";
import { QUERY_VERSION } from "@/lib/contracts/query";
import type { RqlCompileResult } from "@/lib/synthesis/rql/compile";
import { LegacyChartsUnread, legacySqlCharts } from "@/lib/views/dashboards/legacy-chart";

const TEXT = "select time_bucket('1 day', started_at) as d, count(*) from traces group by d";
const OLD = [
  { chart: "sql", query: { version: QUERY_VERSION, kind: "sql", text: TEXT, rqlVersion: 1 } },
];

function refusing(code: "rql_busy" | "parser_unavailable" | "unknown_column") {
  return async (): Promise<RqlCompileResult> => ({
    ok: false,
    error: { code, message: "no", fix: "Try again in 5 seconds.", retryAfterMs: 5_000 },
  });
}

test("an older widget's chart comes from its compiled columns", async () => {
  const { sqlChart } = await legacySqlCharts(OLD, "p");
  assert.equal(sqlChart(TEXT), "line");
});

test("a text that RQL refuses is drawn as a table, for a read and for a write", async () => {
  for (const forWrite of [false, true]) {
    const { sqlChart } = await legacySqlCharts(OLD, "p", {
      forWrite,
      compile: refusing("unknown_column"),
    });
    assert.equal(sqlChart(TEXT), "table");
  }
});

test("a busy parser shows a table on a read, and refuses a write: the stored chart is kept", async () => {
  for (const code of ["rql_busy", "parser_unavailable"] as const) {
    const { sqlChart } = await legacySqlCharts(OLD, "p", { compile: refusing(code) });
    assert.equal(sqlChart(TEXT), "table");
    await assert.rejects(
      legacySqlCharts(OLD, "p", { forWrite: true, compile: refusing(code) }),
      (error) => error instanceof LegacyChartsUnread && /Try again/.test(error.message),
    );
  }
});
