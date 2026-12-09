import assert from "node:assert/strict";
import { test } from "node:test";
import { logTimed } from "./timed-log";

function deps() {
  const lines: { level: string; message: string; fields: Record<string, unknown> }[] = [];
  let clock = 1_000;
  return {
    lines,
    tick: (ms: number) => {
      clock += ms;
    },
    deps: {
      info: (fields: Record<string, unknown>, message: string) =>
        lines.push({ level: "info", message, fields }),
      error: (fields: Record<string, unknown>, message: string) =>
        lines.push({ level: "error", message, fields }),
      now: () => clock,
    },
  };
}

test("a load that ends logs one info line with its fields, its outcome, ok and its duration", async () => {
  const { lines, tick, deps: d } = deps();
  const value = await logTimed(
    "explore_page_load",
    { project_id: "p" },
    async () => {
      tick(42.4);
      return [1, null, 3];
    },
    (results) => ({
      panels: results.length,
      panels_failed: results.filter((r) => r === null).length,
    }),
    d,
  );
  assert.deepEqual(value, [1, null, 3]);
  assert.deepEqual(lines, [
    {
      level: "info",
      message: "explore_page_load",
      fields: { project_id: "p", panels: 3, panels_failed: 1, status: "ok", duration_ms: 42 },
    },
  ]);
});

test("a load that throws logs one error line with the error, and throws it again", async () => {
  const { lines, tick, deps: d } = deps();
  const failure = new Error("pool timeout");
  await assert.rejects(
    logTimed(
      "explore_page_load",
      { project_id: "p" },
      async () => {
        tick(5_000);
        throw failure;
      },
      undefined,
      d,
    ),
    failure,
  );
  assert.equal(lines.length, 1);
  assert.equal(lines[0]?.level, "error");
  assert.deepEqual(lines[0]?.fields, {
    project_id: "p",
    status: "error",
    duration_ms: 5_000,
    err: failure,
  });
});
