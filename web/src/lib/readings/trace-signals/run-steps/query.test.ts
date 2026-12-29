import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClickHouseClient } from "@clickhouse/client";
import { chDateTime, fromChDateTime } from "@/lib/platform/clickhouse/read-sql";
import {
  readNewestStepSpans,
  STEP_SPANS_MAX_MEMORY_BYTES,
} from "@/lib/readings/trace-signals/run-steps/query";

/**
 * How the newest spans are read (ADR-0020): in slices that grow, from the end of the window, so
 * ClickHouse reads only the days it needs. The result itself is in `run-steps.integration.test.ts`.
 */

const DAY_MS = 86_400_000;
const END = new Date("2026-09-02T00:00:00Z");
const daysBack = (days: number) => new Date(END.getTime() - days * DAY_MS);

type Slice = { from: number; to: number; limit: number; memory: unknown };

/** A client over spans of these ages in days. It answers a slice's query and keeps the slice. */
function fakeClient(ages: number[]): { client: ClickHouseClient; slices: Slice[] } {
  const slices: Slice[] = [];
  const client = {
    query: async (request: {
      query: string;
      query_params: Record<string, unknown>;
      clickhouse_settings: Record<string, unknown>;
    }) => {
      const [, from, to] = Object.values(request.query_params).map(String);
      const slice = {
        from: (END.getTime() - fromChDateTime(from ?? "").getTime()) / DAY_MS,
        to: (END.getTime() - fromChDateTime(to ?? "").getTime()) / DAY_MS,
        limit: Number(/LIMIT (\d+)/.exec(request.query)?.[1]),
        memory: request.clickhouse_settings.max_memory_usage,
      };
      slices.push(slice);
      const rows = ages
        .filter((age) => age <= slice.from && age > slice.to)
        .sort((a, b) => a - b)
        .slice(0, slice.limit)
        .map((age) => ({ name: `${age}`, started: chDateTime(daysBack(age)) }));
      return { json: async () => rows };
    },
  } as unknown as ClickHouseClient;
  return { client, slices };
}

const bounds = (slices: Slice[]) => slices.map((slice) => [slice.from, slice.to]);

test("a busy project reads its last day only", async () => {
  const { client, slices } = fakeClient([0.1, 0.2, 0.3, 0.4, 5, 40]);
  const page = await readNewestStepSpans(client, "p", { start: daysBack(90), end: END }, 3);
  assert.deepEqual(bounds(slices), [[1, 0]]);
  assert.equal(page.spans.length, 3);
  assert.equal(page.truncated, true);
});

test("a quiet project reads back in growing slices to the window's start", async () => {
  const { client, slices } = fakeClient([0.5, 50]);
  const page = await readNewestStepSpans(client, "p", { start: daysBack(90), end: END }, 3);
  assert.deepEqual(bounds(slices), [
    [1, 0],
    [3, 1],
    [7, 3],
    [15, 7],
    [31, 15],
    [63, 31],
    [90, 63],
  ]);
  assert.deepEqual(
    page.spans.map((span) => span.name),
    ["0.5", "50"],
  );
  assert.equal(page.truncated, false);
});

test("a slice asks only for the spans still missing, and the read stops when it has them", async () => {
  const { client, slices } = fakeClient([0.5, 2, 2.5, 5, 6, 20]);
  const page = await readNewestStepSpans(client, "p", { start: daysBack(90), end: END }, 3);
  assert.deepEqual(
    slices.map((slice) => slice.limit),
    [4, 3, 1],
  );
  assert.deepEqual(
    page.spans.map((span) => span.name),
    ["0.5", "2", "2.5"],
  );
  assert.equal(page.truncated, true);
});

test("each slice has its own memory limit", async () => {
  const { client, slices } = fakeClient([]);
  await readNewestStepSpans(client, "p", { start: daysBack(3), end: END }, 3);
  assert.equal(slices.length, 2);
  for (const slice of slices) assert.equal(slice.memory, String(STEP_SPANS_MAX_MEMORY_BYTES));
});
