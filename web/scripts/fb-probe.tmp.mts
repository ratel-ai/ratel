import { compileRql } from "@/lib/synthesis/rql/compile";
import { inProcessAstParser } from "@/lib/synthesis/rql/adapters/pgsql-ast-parser";
import { printClickHouse } from "@/lib/synthesis/rql/domain/dialect/clickhouse";
const NOW = new Date("2026-11-25T12:00:00.000Z");
for (const t of process.argv.slice(2)) {
  const r = await compileRql(t, { now: NOW }, inProcessAstParser);
  if (!r.ok) { console.log(t, r.error); continue; }
  const p = printClickHouse(r.query, r.limit);
  console.log(JSON.stringify({ t, sql: p.sql, params: p.params, limitParam: p.limitParam }));
}
process.exit(0);
