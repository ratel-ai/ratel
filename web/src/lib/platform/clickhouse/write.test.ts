import assert from "node:assert/strict";
import { test } from "node:test";
import { resetConfigForTests } from "@/config";
import { clickHouseCopyStep } from "./write";

test("without a ClickHouse URL a copy step runs no copy and reports nothing", async () => {
  const saved = process.env.CLICKHOUSE_URL;
  delete process.env.CLICKHOUSE_URL;
  resetConfigForTests();
  try {
    let runs = 0;
    const step = clickHouseCopyStep("clickhouse_copy_x", "x", [
      async () => {
        runs += 1;
        return { copied: 1, deleted: 0, lagMs: 0, caughtUp: true };
      },
    ]);
    assert.equal(await step.run(), undefined);
    assert.equal(runs, 0);
  } finally {
    if (saved !== undefined) process.env.CLICKHOUSE_URL = saved;
    resetConfigForTests();
  }
});

test("a copy step sums its copies and reports the largest lag under its prefix", async () => {
  const saved = process.env.CLICKHOUSE_URL;
  process.env.CLICKHOUSE_URL = "http://localhost:1";
  resetConfigForTests();
  try {
    const step = clickHouseCopyStep(
      "clickhouse_copy_x",
      "x",
      [
        async () => ({ copied: 2, deleted: 1, lagMs: 40, caughtUp: true }),
        async () => ({ copied: 3, deleted: 0, lagMs: 900, caughtUp: false }),
      ],
      () => ({}) as never,
    );
    assert.deepEqual(await step.run(), { xCopied: 5, xDeleted: 1, xCopyLagMs: 900 });
  } finally {
    if (saved === undefined) delete process.env.CLICKHOUSE_URL;
    else process.env.CLICKHOUSE_URL = saved;
    resetConfigForTests();
  }
});
