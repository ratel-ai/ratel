"use client";

import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import Link from "next/link";
import { type ReactNode, useMemo, useState } from "react";
import { ToolBadges, TruncatedText } from "@/components/console/traces/cells";
import type { SqlResult } from "@/lib/synthesis/metrics/query";
import {
  formatDuration,
  formatInteger,
  formatMoney,
  formatTimestamp,
  MISSING,
  shortId,
} from "@/lib/synthesis/traces/v2/format";
import {
  cellHref,
  nextSort,
  type ResultRow,
  type ResultSort,
  resultRows,
  sortedRows,
} from "@/lib/views/dashboards/result-table";
import { RECORDS_PAGE_SIZE } from "@/lib/views/traces/records";

const NUMERIC_TYPES: readonly string[] = ["number", "integer"];
const NUMBER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });

/**
 * The rows of an RQL query as they are: each value in the format of its type, and each trace,
 * session and span id a link to its page. The browser sorts and pages the rows it has.
 */
export function ResultTable({
  projectId,
  result,
  label,
  fill,
}: {
  projectId: string;
  result: SqlResult;
  label: string;
  fill: boolean;
}) {
  const view = useResultRows(result);
  return (
    <ResultFrame view={view} fill={fill}>
      <DataTable
        caption={label}
        density="compact"
        rows={view.rows}
        rowKey={resultRowKey}
        sort={view.sort}
        columns={result.columns.map((_, index) => valueColumn({ projectId, result, index, view }))}
      />
    </ResultFrame>
  );
}

/** The rows of one page in the order of the sort, and what changes both. */
export interface ResultView {
  rows: readonly ResultRow[];
  /** As `DataTable` reads it: the column by its position. */
  sort: { id: string; direction: ResultSort["direction"] } | undefined;
  sortBy: (column: number, first: ResultSort["direction"]) => void;
  page: number;
  total: number;
  goTo: (page: number) => void;
}

export function useResultRows(result: SqlResult): ResultView {
  const [state, setState] = useState<{ of: SqlResult; sort: ResultSort | null; page: number }>({
    of: result,
    sort: null,
    page: 0,
  });
  // New rows start at their first page. The sort stays while its column does.
  const current =
    state.of === result
      ? state
      : { of: result, sort: sameColumns(state.of, result) ? state.sort : null, page: 0 };
  if (current !== state) setState(current);
  const { sort, page } = current;
  const sorted = useMemo(
    () => sortedRows(resultRows(result), sort, result.columns),
    [result, sort],
  );
  const rows = useMemo(
    () => sorted.slice(page * RECORDS_PAGE_SIZE, (page + 1) * RECORDS_PAGE_SIZE),
    [sorted, page],
  );
  return {
    rows,
    sort: sort ? { id: columnId(sort.column), direction: sort.direction } : undefined,
    sortBy: (column, first) =>
      setState({ of: result, sort: nextSort(sort, column, first), page: 0 }),
    page,
    total: sorted.length,
    goTo: (next) => setState({ of: result, sort, page: next }),
  };
}

export const resultRowKey = ({ index }: ResultRow) => String(index);

/** One column of the query: sortable, with its values in their format. */
export function valueColumn({
  projectId,
  result,
  index,
  view,
}: {
  projectId: string;
  result: SqlResult;
  index: number;
  view: ResultView;
}): Column<ResultRow> & Required<Pick<Column<ResultRow>, "onSort" | "defaultDirection">> {
  const { name, type } = result.columns[index];
  const numeric = NUMERIC_TYPES.includes(type);
  const first = numeric || type === "timestamp" ? "desc" : "asc";
  return {
    id: columnId(index),
    header: name,
    className: numeric ? "whitespace-nowrap" : "max-w-80",
    ...(numeric ? { align: "right" as const } : {}),
    defaultDirection: first,
    onSort: () => view.sortBy(index, first),
    cell: ({ cells }) => (
      <ResultValue projectId={projectId} result={result} cells={cells} index={index} />
    ),
  };
}

/** The way a value reads: its link, its unit, then its type. */
export function ResultValue({
  projectId,
  result,
  cells,
  index,
}: {
  projectId: string;
  result: SqlResult;
  cells: readonly unknown[];
  index: number;
}): ReactNode {
  const value = cells[index];
  const { link, unit } = result.shape?.columns[index] ?? {};
  if (value === null || value === undefined) return <NoValue />;
  const href = cellHref(projectId, link, cells, index);
  if (href !== null)
    return (
      <Link
        href={href}
        title={String(value)}
        className="rounded font-mono text-xs whitespace-nowrap text-fg-muted underline decoration-line-strong underline-offset-4 outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
      >
        {shortId(String(value))}
      </Link>
    );
  if (typeof value === "number") {
    // The exact value stays in the title: a list rounds it.
    if (unit === "duration") return <span title={`${value} ms`}>{formatDuration(value)}</span>;
    if (unit === "cost") return <span title={`$${value}`}>{formatMoney(value)}</span>;
    return result.columns[index]?.type === "integer" ? formatInteger(value) : NUMBER.format(value);
  }
  if (typeof value === "boolean")
    return <span className={value ? undefined : "text-fg-subtle"}>{value ? "Yes" : "No"}</span>;
  if (Array.isArray(value))
    return value.length === 0 ? <NoValue /> : <ToolBadges tools={value.map(String)} />;
  if (typeof value !== "string") return <TruncatedText text={JSON.stringify(value)} />;
  if (result.columns[index]?.type === "timestamp")
    return <span className="whitespace-nowrap tabular-nums">{formatTimestamp(value)}</span>;
  return <TruncatedText text={value} />;
}

export function NoValue() {
  return (
    <span className="text-fg-subtle">
      <span aria-hidden>{MISSING}</span>
      <span className="sr-only">No value</span>
    </span>
  );
}

/** The table in its place: it scrolls sideways when its columns need more room, with its pages under it. */
export function ResultFrame({
  view: { page, total, goTo },
  fill,
  children,
}: {
  view: ResultView;
  /** In a card, which scrolls. */
  fill: boolean;
  children: ReactNode;
}) {
  const from = page * RECORDS_PAGE_SIZE;
  const to = Math.min(total, from + RECORDS_PAGE_SIZE);
  return (
    <>
      <div className={cn("min-w-0", !fill && "overflow-x-auto")}>{children}</div>
      {total > RECORDS_PAGE_SIZE ? (
        <div className="flex min-h-8 shrink-0 items-center gap-2 text-xs text-fg-subtle">
          <span aria-live="polite" className="tabular-nums">
            {formatInteger(from + 1)} to {formatInteger(to)} of {formatInteger(total)} rows
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto"
            disabled={page === 0}
            onClick={() => goTo(page - 1)}
          >
            Previous
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={to >= total}
            onClick={() => goTo(page + 1)}
          >
            Next
          </Button>
        </div>
      ) : null}
    </>
  );
}

export const columnId = (index: number) => `c${index}`;

function sameColumns(a: SqlResult, b: SqlResult): boolean {
  return JSON.stringify(a.columns) === JSON.stringify(b.columns);
}
