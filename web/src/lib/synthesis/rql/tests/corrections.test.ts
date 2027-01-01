import assert from "node:assert/strict";
import { test } from "node:test";
import { compileRql } from "../compile";
import { RQL_TABLES } from "../domain/catalog";
import { syntaxCorrection } from "../domain/corrections";

const NOW = new Date("2026-11-25T12:00:00.000Z");
// Each query runs with no content access: a fix must not name a form that such a caller cannot run.

async function refused(text: string) {
  const result = await compileRql(text, { now: NOW, content: "withheld" });
  if (result.ok) assert.fail(`compiled: ${text}`);
  return result.error;
}

/** The time column that each table shows for its rows. */
const TIME_COLUMN: Record<string, string> = {
  events: "started_at",
  traces: "started_at",
  scores: "trace_started_at",
  sessions: "first_trace_at",
  users: "first_trace_at",
  prompts: "occurred_at",
  tool_calls: "occurred_at",
};

test("a common name for the time gives the time column of the table", async () => {
  for (const table of RQL_TABLES) {
    for (const name of ["start_time", "timestamp", "created_at"]) {
      const error = await refused(`select min(${name}) from ${table.name}`);
      assert.equal(error.code, "unknown_column");
      assert.ok(
        error.fix.startsWith(`Did you mean ${TIME_COLUMN[table.name]}? The columns of `),
        `${name} on ${table.name}: ${error.fix}`,
      );
    }
  }
});

test("the text of an error has no column: the fix says so, names get_span and keeps the columns", async () => {
  for (const table of RQL_TABLES) {
    for (const name of ["error_message", "status_message"]) {
      const { code, fix } = await refused(`select ${name} from ${table.name}`);
      assert.equal(code, "unknown_column");
      assert.match(
        fix,
        /^RQL has no column for the text of an error\. .*attributes\['error\.type'\].*get_span.*message and stack trace/,
      );
      assert.doesNotMatch(fix, /Did you mean/);
      assert.ok(fix.endsWith(`${table.columns.map((column) => column.name).join(", ")}.`), fix);
    }
  }
});

test("a name that another table or an expression has gives that way to read it", async () => {
  const cases: [string, RegExp][] = [
    ["select tool_name from tool_calls", /^Did you mean tool\?/],
    ["select tool_name from traces", /^Did you mean tools\?/],
    ["select tool_name from events", /^Read it with attributes\['gen_ai\.tool\.name'\]/],
    ["select error_type from events", /^Read it with attributes\['error\.type'\]/],
    ["select error_type from traces", /attributes\['error\.type'\] on the table events/],
    ["select root_name from traces", /name on the table events, where parent_span_id is null/],
    ["select status_code from traces", /^Did you mean has_error\?/],
    ["select status_code from tool_calls", /^Did you mean status\?/],
  ];
  for (const [text, fix] of cases) {
    const error = await refused(text);
    assert.equal(error.code, "unknown_column", text);
    assert.match(error.fix, fix, text);
    assert.match(error.fix, /The columns of /, text);
  }
});

test("each query that a fix names compiles", async () => {
  for (const text of [
    "select attributes['gen_ai.tool.name'] as tool, count(*) from events where type = 'tool_call' group by tool",
    "select attributes['error.type'] as error_type, count(*) from events where status = 'error' group by error_type",
    "select name, count(*) from events where parent_span_id is null group by name",
    "select trace_id, span_id from events where status = 'error'",
  ]) {
    const result = await compileRql(text, { now: NOW, content: "withheld" });
    assert.ok(result.ok, `${text}: ${result.ok ? "" : result.error.message}`);
  }
});

test("a function of ClickHouse or Postgres gives the RQL call, with the column of the query", async () => {
  const cases: [string, string][] = [
    ["select toStartOfHour(started_at) from traces", "time_bucket('1 hour', started_at)"],
    ["select toStartOfHour(occurred_at) from prompts", "time_bucket('1 hour', occurred_at)"],
    // A wrong column in it is corrected too, or the next try fails again.
    ["select toStartOfHour(timestamp) from tool_calls", "time_bucket('1 hour', occurred_at)"],
    ["select toStartOfDay(started_at) from traces", "time_bucket('1 day', started_at)"],
    [
      "select toStartOfFifteenMinutes(started_at) from traces",
      "time_bucket('15 minutes', started_at)",
    ],
    ["select toDate(started_at) from traces", "time_bucket('1 day', started_at)"],
    ["select date_trunc('week', started_at) from traces", "time_bucket('1 week', started_at)"],
    ["select quantile(duration_ms, 0.9) from traces", "percentile(x, 0.95)"],
    ["select uniqExact(trace_id) from events", "count_distinct(x)"],
    ["select trace_id from traces where has(tools, 'x')", "contains(list, 'value')"],
    ["select if(has_error, 1, 0) from traces", "count_if(condition)"],
  ];
  for (const [text, call] of cases) {
    const error = await refused(text);
    assert.equal(error.code, "unknown_function", text);
    assert.ok(error.fix.includes(call), `${text}: ${error.fix}`);
  }
});

test("a call with the wrong arguments gives the correct call", async () => {
  const cases: [string, string][] = [
    ["select count() from traces", "Write count(*)"],
    ["select time_bucket(started_at, '1 hour') from traces", "time_bucket('1 hour', started_at)"],
    ["select time_bucket(started_at, '1 day') from prompts", "time_bucket('1 day', occurred_at)"],
    ["select time_bucket(started_at) from traces", "time_bucket('1 hour', started_at)"],
    ["select time_bucket('1 day') from tool_calls", "time_bucket('1 day', occurred_at)"],
  ];
  for (const [text, call] of cases) {
    const error = await refused(text);
    assert.equal(error.code, "wrong_arguments", `${text}: ${error.message}`);
    assert.ok(error.fix.includes(call), `${text}: ${error.fix}`);
  }
});

test("a text that does not parse gives the RQL form of what it tried", async () => {
  const cases: [string, string][] = [
    ["select trace_id from traces where agents contains 'fill'", "Write contains(agents, 'value')"],
    ["select time_bucket(1 day) from traces", "Write time_bucket('1 day', "],
    [
      "select toStartOfInterval(started_at, interval 6 hour) from traces",
      "Write time_bucket('6 hours', ",
    ],
    ["select quantile(0.95)(duration_ms) from traces", "Write percentile(duration_ms, 0.95)"],
    ["select trace_id from traces where started_at > now() - interval 1 day", "not the query"],
    [
      "select trace_id from traces where tools not contains 'x'",
      "Write not contains(tools, 'value')",
    ],
    ["select time_bucket(6 hours, known_at) from tool_calls", "time_bucket('6 hours', known_at)"],
    [
      "select time_bucket(1 hour, last_trace_at) from sessions",
      "time_bucket('1 hour', last_trace_at)",
    ],
  ];
  for (const [text, form] of cases) {
    const error = await refused(text);
    assert.equal(error.code, "syntax_error", text);
    assert.ok(error.fix.includes(form), `${text}: ${error.fix}`);
    assert.ok(error.fix.includes("Write one SELECT statement: select <columns>"), error.fix);
  }
});

test("a text that RQL cannot correct for sure gets the grammar alone", async () => {
  for (const text of [
    "select trace_id from traces where has_error and contains  (tools, 'x') and and",
    "select trace_id from traces where nope contains 'x'",
    "select time_bucket(0 hour, started_at) from traces",
    "select quantileExact(95)(duration_ms) from traces",
    "select quantile(.)(duration_ms) from traces",
    "select quantile(0.5)(nope) from traces",
    "select trace_id -- tools contains y\nfrom traces where and",
    "select time_bucket(1 day, d) from (select started_at as d from traces) as s",
  ]) {
    const error = await refused(text);
    assert.equal(error.code, "syntax_error", text);
    assert.match(error.fix, /^Write one SELECT statement/, text);
  }
});

test("a bucket size that RQL does not have, or cannot read, is never replaced with another one", async () => {
  for (const text of [
    "select date_trunc('month', started_at) from traces",
    "select time_bucket(started_at, '1 month') from traces",
    "select toStartOfInterval(started_at, interval '6 hours') from traces",
    "select toStartOfInterval(started_at, interval 1 month) from traces",
    "select toStartOfInterval(started_at, toIntervalHour(6)) from traces",
    "select date_trunc(day, started_at) from traces",
    "select time_bucket(day, started_at) from traces",
    "select time_bucket(3600, started_at) from traces",
    "select time_bucket(started_at, 6) from traces",
  ]) {
    const { fix } = await refused(text);
    assert.ok(
      fix.includes("time_bucket('<n> minute|hour|day|week', started_at)"),
      `${text}: ${fix}`,
    );
  }
});

test("a function with a size in its name keeps it, whatever its other arguments", async () => {
  const { fix } = await refused("select toStartOfHour(started_at, 'UTC') from traces");
  assert.equal(fix, "Use time_bucket('1 hour', started_at).");
});

test("a date in a text needs no function", async () => {
  for (const fn of ["toDate", "date"]) {
    const { fix } = await refused(
      `select trace_id from traces where started_at > ${fn}('2026-11-01')`,
    );
    assert.match(fix, /^Compare a timestamp with a text like '2026-11-01T00:00:00Z'/, fn);
  }
});

test("each time_bucket, contains and percentile call that a fix suggests compiles", async () => {
  for (const table of RQL_TABLES) {
    const time = TIME_COLUMN[table.name];
    for (const call of [
      "toStartOfHour(nope)",
      `toStartOfHour(${time})`,
      `date_trunc('week', ${time})`,
      `time_bucket(${time}, '2 days')`,
      "time_bucket('1 day')",
      "time_bucket(5 minutes)",
      `toStartOfInterval(${time}, interval 6 hour)`,
      "quantile(0.9)(duration_ms)",
      "quantile(0.9)(cost_usd)",
      "tools contains 'x'",
      "models not contains 'x'",
    ]) {
      const { fix } = await refused(`select ${call} from ${table.name}`);
      const suggested =
        /^(?:Use|Write) ((?:not )?(?:time_bucket|contains|percentile)\(.*?\))\./.exec(fix)?.[1];
      if (!suggested) continue;
      const result = await compileRql(`select ${suggested} as x from ${table.name}`, {
        now: NOW,
        content: "withheld",
      });
      assert.ok(result.ok, `${call} on ${table.name}: ${suggested}`);
    }
  }
});

test("a subquery gives a near name of its own columns, also for the text of an error", async () => {
  const { fix } = await refused(
    "select error_message from (select attributes['error.message'] as error_msg from events) as s",
  );
  assert.equal(fix, "Did you mean error_msg? The columns of the subquery are error_msg.");
});

test("a syntax fix ignores what is inside a text literal, and reads a long text in linear time", () => {
  assert.equal(
    syntaxCorrection("select from traces where name = 'a contains 1 interval 1 day'"),
    "",
  );
  const started = performance.now();
  for (const part of ["a contains ", "quantile(", "time_bucket(1 ", "interval 1 ", "''", " "]) {
    syntaxCorrection(part.repeat(4000 / part.length));
  }
  assert.ok(performance.now() - started < 1_000);
});

test("a hint is no column of its table, and names one column only", () => {
  for (const table of RQL_TABLES) {
    for (const hint of table.columns.flatMap((column) => column.hints ?? [])) {
      assert.ok(
        !table.columns.some((column) => column.name === hint),
        `${table.name}: the hint ${hint} is a column`,
      );
    }
    const hints = table.columns.flatMap((column) => column.hints ?? []);
    assert.equal(new Set(hints).size, hints.length, `${table.name}: two columns have one hint`);
  }
});
