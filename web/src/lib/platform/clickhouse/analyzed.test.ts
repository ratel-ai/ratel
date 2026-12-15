import assert from "node:assert/strict";
import { after, test } from "node:test";
import { composition } from "@/lib/composition/ports";
import type { AnalysisFilterPort } from "@/lib/contracts/analysis-filter";
import { analysisReadClient } from "@/lib/platform/clickhouse/analyzed";
import { render } from "@/lib/platform/clickhouse/read-sql";

const PROJECT = "00000000-0000-4000-8000-0000000000a1";
const SINCE = new Date("2026-12-01T00:00:00Z");
const before = composition.analysisFilter;
after(() => {
  composition.analysisFilter = before;
});

function withFilter(filter: AnalysisFilterPort): void {
  composition.analysisFilter = filter;
}

test("the open-source edition skips no trace: the read has no analysis condition", async () => {
  withFilter({ analyzedTraceCondition: async () => undefined });
  const read = await analysisReadClient(PROJECT, SINCE);
  assert.ok(read.client);
  assert.equal(read.analyzed(), undefined);
});

test("the traces an edition skips are left out by trace id, on the column the read names", async () => {
  const asked: [string, Date][] = [];
  withFilter({
    analyzedTraceCondition: async () => undefined,
    skippedTraceIds: async (projectId, since) => {
      asked.push([projectId, since]);
      return ["trace-a", "trace-b"];
    },
  });
  const read = await analysisReadClient(PROJECT, SINCE);
  assert.deepEqual(asked, [[PROJECT, SINCE]]);
  const plain = render(read.analyzed() as NonNullable<ReturnType<typeof read.analyzed>>);
  assert.match(plain.query, /^\(trace_id IS NULL OR trace_id NOT IN \{p0:Array\(String\)\}\)$/);
  assert.deepEqual(Object.values(plain.params), [["trace-a", "trace-b"]]);
  const named = render(
    read.analyzed("s.trace_id") as NonNullable<ReturnType<typeof read.analyzed>>,
  );
  assert.match(named.query, /^\(s\.trace_id IS NULL OR s\.trace_id NOT IN /);
  assert.throws(() => read.analyzed("trace_id; DROP TABLE spans"), /not a column/);
});

test("an edition with no skipped trace in the window adds no condition", async () => {
  withFilter({ analyzedTraceCondition: async () => undefined, skippedTraceIds: async () => [] });
  assert.equal((await analysisReadClient(PROJECT, SINCE)).analyzed(), undefined);
});
