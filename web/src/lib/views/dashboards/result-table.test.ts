import assert from "node:assert/strict";
import { test } from "node:test";
import type { SqlResult } from "@/lib/synthesis/metrics/query";
import { RQL_LIMITS } from "@/lib/synthesis/rql/domain/limits";
import {
  cellHref,
  exactDuration,
  exactMoney,
  nextSort,
  recordKey,
  recordLayout,
  recordsRequest,
  resultRows,
  sortedRows,
} from "./result-table";

/** How the rows of a query become a table: the order, the links and the columns of a record. */

const column = (type: string, values: unknown[]): SqlResult => ({
  kind: "sql",
  columns: [{ name: "value", type }],
  rows: values.map((value) => [value]),
  truncated: false,
});
const sorted = (result: SqlResult, direction: "asc" | "desc") =>
  sortedRows(resultRows(result), { column: 0, direction }, result.columns).map(
    ({ cells }) => cells[0],
  );

test("a sort orders each type by its value, with no value last both ways", () => {
  for (const [type, ordered] of [
    ["number", [-1, 2, 10]],
    ["integer", [2, 10, 100]],
    ["boolean", [false, true]],
    ["timestamp", ["2026-01-02T00:00:00.000Z", "2026-01-10T00:00:00.000Z"]],
    ["text", ["apple", "Banana", "run 2", "run 10"]],
    [
      "text_list",
      [
        ["a", "b"],
        ["a", "c"],
      ],
    ],
  ] as const) {
    const shuffled = [null, ...ordered].reverse();
    assert.deepEqual(sorted(column(type, shuffled), "asc"), [...ordered, null], type);
    assert.deepEqual(
      sorted(column(type, shuffled), "desc"),
      [...ordered].reverse().concat([null] as never[]),
      type,
    );
  }
});

test("rows of one value keep the order of the query, and no sort is that order", () => {
  const result: SqlResult = {
    kind: "sql",
    columns: [
      { name: "a", type: "text" },
      { name: "a", type: "integer" },
    ],
    rows: [
      ["x", 1],
      ["y", 0],
      ["z", 1],
    ],
    truncated: false,
  };
  const rows = resultRows(result);
  const order = (sort: Parameters<typeof sortedRows>[1]) =>
    sortedRows(rows, sort, result.columns).map(({ index }) => index);
  assert.deepEqual(order(null), [0, 1, 2]);
  // The second column of the same name is its own column.
  assert.deepEqual(order({ column: 1, direction: "desc" }), [0, 2, 1]);
  assert.deepEqual(order({ column: 1, direction: "asc" }), [1, 0, 2]);
});

test("a header sorts, then turns the sort, then gives back the order of the query", () => {
  const down = nextSort(null, 2, "desc");
  const up = nextSort(down, 2, "desc");
  assert.deepEqual(down, { column: 2, direction: "desc" });
  assert.deepEqual(up, { column: 2, direction: "asc" });
  assert.equal(nextSort(up, 2, "desc"), null);
  assert.deepEqual(nextSort(up, 0, "asc"), { column: 0, direction: "asc" });
});

test("an id links to its page, a span inside its trace, and a missing id to nothing", () => {
  const cells = ["t/1", "s 1", "0a"];
  assert.equal(cellHref("p", { to: "trace" }, cells, 0), "/project/p/traces/t%2F1");
  assert.equal(cellHref("p", { to: "session" }, cells, 1), "/project/p/sessions/s%201");
  assert.equal(
    cellHref("p", { to: "span", trace: 0 }, cells, 2),
    "/project/p/traces/t%2F1?span=0a",
  );
  assert.equal(cellHref("p", { to: "span", trace: 0 }, [null, "s", "0a"], 2), null);
  assert.equal(cellHref("p", { to: "trace" }, [null], 0), null);
  assert.equal(cellHref("p", { to: "session" }, [""], 0), null);
  assert.equal(cellHref("p", undefined, cells, 0), null);
  // RQL cuts a long cell: its start is no id, and can end in half a character.
  const cut = `${"s".repeat(RQL_LIMITS.maxCellChars - 1)}\ud83d`;
  assert.equal(cellHref("p", { to: "session" }, [cut], 0), null);
  assert.equal(recordKey({ kind: "session", id: 0 }, [cut]), null);
});

test("a selected column takes its place in the record's table, and any other value is kept beside", () => {
  const layout = recordLayout({
    kind: "sql",
    columns: ["started_at", "t", "has_error", "cost_usd", "spend", "trace_id"].map((name) => ({
      name,
      type: "text",
    })),
    rows: [],
    truncated: false,
    shape: {
      table: "traces",
      entity: { kind: "trace", id: 1 },
      columns: [
        { source: "started_at" },
        { link: { to: "trace" } },
        { source: "has_error" },
        { source: "cost_usd", unit: "cost" },
        { unit: "cost" },
        { source: "trace_id", link: { to: "trace" } },
      ],
    },
  });
  assert.deepEqual(layout, { id: 1, standard: { started: 0, cost: 3 }, extra: [2, 4, 5] });
});

test("each selected column of a record is shown exactly once", () => {
  const sources = {
    traces: ["trace_id", "started_at", "duration_ms", "tools", "cost_usd", "input_tokens"],
    sessions: ["session_id", "trace_count", "first_trace_at", "total_duration_ms", "cost_usd"],
    events: ["trace_id", "span_id", "name", "status", "started_at", "duration_ms", "cost_usd"],
    tool_calls: ["trace_id", "span_id", "tool", "status", "occurred_at", "duration_ms"],
  } as const;
  for (const [table, names] of Object.entries(sources)) {
    const entity =
      table === "traces"
        ? ({ kind: "trace", id: 0 } as const)
        : table === "sessions"
          ? ({ kind: "session", id: 0 } as const)
          : ({ kind: "span", traceId: 0, spanId: 1 } as const);
    const layout = recordLayout({
      kind: "sql",
      columns: names.map((name) => ({ name, type: "text" })),
      rows: [],
      truncated: false,
      shape: {
        table: table as keyof typeof sources,
        entity,
        columns: names.map((source) => ({ source })),
      },
    });
    assert.ok(layout);
    const shown = [layout.id, ...Object.values(layout.standard), ...layout.extra];
    assert.deepEqual(
      shown.toSorted((a, b) => a - b),
      names.map((_, index) => index),
      table,
    );
  }
});

test("the cost of a session in the window does not stand for the cost of the whole session", () => {
  const layout = recordLayout({
    ...column("text", []),
    columns: ["session_id", "cost_usd"].map((name) => ({ name, type: "text" })),
    shape: {
      table: "sessions",
      entity: { kind: "session", id: 0 },
      columns: [{ source: "session_id" }, { source: "cost_usd", unit: "cost" }],
    },
  });
  assert.deepEqual(layout, { id: 0, standard: {}, extra: [1] });
});

test("a computed duration keeps its sign, and a small cost its digits", () => {
  assert.deepEqual([-1200, 0, 1200].map(exactDuration), ["-1.2\u00a0s", "0\u00a0ms", "1.2\u00a0s"]);
  assert.deepEqual([0, 0.0012, 0.0045, 0.0124, 0.5, 12.345, -0.0012, 0.0000031].map(exactMoney), [
    "$0.00",
    "$0.0012",
    "$0.0045",
    "$0.0124",
    "$0.50",
    "$12.35",
    "-$0.0012",
    "$0.0000031",
  ]);
});

test("one read names each record of the page once, and skips a row with no id", () => {
  const rows = [
    ["t1", "s1"],
    ["t1", "s1"],
    ["t1", null],
    [null, "s2"],
    ["t2", "s1"],
  ].map((cells, index) => ({ index, cells }));
  const span = { kind: "span", traceId: 0, spanId: 1 } as const;
  assert.deepEqual(recordsRequest(span, rows), {
    kind: "span",
    keys: [
      { traceId: "t1", spanId: "s1" },
      { traceId: "t2", spanId: "s1" },
    ],
  });
  assert.deepEqual(recordsRequest({ kind: "trace", id: 0 }, rows), {
    kind: "trace",
    ids: ["t1", "t2"],
  });
  // Another order of the rows is the same read.
  assert.deepEqual(recordsRequest(span, rows.toReversed()), recordsRequest(span, rows));
  assert.equal(recordsRequest({ kind: "session", id: 0 }, [{ index: 0, cells: [null] }]), null);
  // Two spans of one id in two traces are two records.
  assert.notEqual(recordKey(span, rows[0].cells), recordKey(span, rows[4].cells));
});
