import assert from "node:assert/strict";
import { test } from "node:test";
import { parserLogReporter } from "../parser-log";

type Line = { level: "info" | "warn" | "error"; message: string; fields: Record<string, unknown> };

function sink() {
  const lines: Line[] = [];
  const log = (level: Line["level"]) => (fields: Record<string, unknown>, message: string) =>
    lines.push({ level, message, fields });
  return { lines, log: { info: log("info"), warn: log("warn"), error: log("error") } };
}

test("a failed start is an error line with its reason, its time and the next start", () => {
  const { lines, log } = sink();
  parserLogReporter(log, { role: "api" })({
    kind: "start_failed",
    reason: "gave_up",
    message: "the parser did not start in 60000 ms",
    waitedMs: 60_000.4,
    failures: 2,
    retryInMs: 2_000,
  });
  assert.deepEqual(lines, [
    {
      level: "error",
      message: "rql_parser_start_failed",
      fields: {
        role: "api",
        reason: "gave_up",
        error: "the parser did not start in 60000 ms",
        duration_ms: 60_000,
        failures: 2,
        retry_in_ms: 2_000,
      },
    },
  ]);
});

test("a slow start and a late start are warn lines; a start in time is info", () => {
  const { lines, log } = sink();
  const report = parserLogReporter(log, { role: "all" });
  report({ kind: "ready", startMs: 300.2, waitedMs: 320, slow: false, warmedTexts: 9 });
  report({ kind: "late", waitedMs: 2_000 });
  report({ kind: "ready", startMs: 3_500, waitedMs: 3_600, slow: true, warmedTexts: 0 });
  assert.deepEqual(
    lines.map(({ level, message, fields }) => [level, message, fields.duration_ms]),
    [
      ["info", "rql_parser_ready", 300],
      ["warn", "rql_parser_late", 2_000],
      ["warn", "rql_parser_slow_start", 3_500],
    ],
  );
  // A start says how many warm-up texts its worker parsed: zero is a cold worker.
  assert.deepEqual(
    lines.map(({ fields }) => fields.warmed_texts),
    [9, undefined, 0],
  );
});

test("a parse in process is a warn line with its project, at most one line in 10 s with the count", () => {
  const { lines, log } = sink();
  let now = 0;
  const report = parserLogReporter(log, { role: "api", now: () => now });
  const fallback = (project: string) =>
    report({ kind: "fallback", reason: "the parser is starting", project, parseMs: 12.6 });
  fallback("p1");
  fallback("p2");
  now = 5_000;
  fallback("p1");
  now = 10_001;
  fallback("p3");
  assert.deepEqual(
    lines.map(({ level, message, fields }) => ({ level, message, ...fields })),
    [
      {
        level: "warn",
        message: "rql_parse_fallback",
        role: "api",
        reason: "the parser is starting",
        project_id: "p1",
        duration_ms: 13,
        count: 1,
      },
      {
        level: "warn",
        message: "rql_parse_fallback",
        role: "api",
        reason: "the parser is starting",
        project_id: "p3",
        duration_ms: 13,
        count: 3,
      },
    ],
  );
});

test("a parse in process with no project has no project id", () => {
  const { lines, log } = sink();
  parserLogReporter(log, { role: "api" })({
    kind: "fallback",
    reason: "x",
    project: "",
    parseMs: 1,
  });
  assert.equal("project_id" in (lines[0]?.fields ?? {}), false);
});
