import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChSql } from "@/lib/platform/clickhouse/read-sql";
import type { EvalData } from "../../../../sandbox/project-agent/data";
import { lineOf, runsUntilSameTime } from "../../../../sandbox/project-agent/figures";

/** The expected figures of the project agent's eval (`web/sandbox/project-agent/figures.ts`). */

const DAY_MS = 86_400_000;
const NOW = new Date("2026-12-18T15:31:52Z");

test("the week before stops at the same time of day as the last 7 days", async () => {
  const windows: Record<string, number> = {
    "2026-12-12T00:00:00.000Z 2026-12-18T15:31:52.000Z": 136,
    "2026-12-05T00:00:00.000Z 2026-12-11T15:31:52.000Z": 129,
  };
  const data: EvalData = {
    projectId: "project",
    now: NOW,
    since: (days) => new Date(NOW.getTime() - days * DAY_MS),
    dayStart: (daysAgo) => new Date(Date.UTC(2026, 11, 18 - daysAgo)),
    rows: async () => [],
    numbers: async (query) => ({ runs: windows[datesOf(query).join(" ")] }) as never,
  };

  assert.deepEqual(await runsUntilSameTime(data), { last: 136, before: 129 });
});

test("the judge reads that the count until the same time needs its own last 7 days", () => {
  const fact = { name: "runs of the 7 days before", number: [143, 145] };
  assert.equal(lineOf(fact), "Asked, runs of the 7 days before: 143 or 145");
  assert.equal(
    lineOf({ ...fact, orPair: { last: 136, before: 129 } }),
    "Asked, runs of the 7 days before: 143 or 145, or 129 until the same time of day, only with 136 for the last 7 days",
  );
});

/** The times that a query has as parameters, in their order. */
function datesOf({ parts }: ChSql): string[] {
  return parts.flatMap((part) => {
    if (typeof part === "string") return [];
    if ("parts" in part) return datesOf(part);
    return part.value instanceof Date ? [part.value.toISOString()] : [];
  });
}
