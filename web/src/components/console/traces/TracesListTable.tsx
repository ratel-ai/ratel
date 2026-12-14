"use client";

import { cn } from "@ratel/design-system/cn";
import { type Column, DataTable, type DataTableProps } from "@ratel/design-system/data-table";
import { shortId } from "@/lib/synthesis/traces/v2/format";

/**
 * The one list layout of the Traces tabs
 * (RC-503, decision sessions-first): Sessions and Turns are the same table,
 * the tab's own columns and the ID, which leads unless the row has something
 * better to say first (`idLast`). A row opens its Panel.
 */
export function TracesListTable<T>({
  idOf,
  idLast = false,
  columns,
  ...table
}: Omit<DataTableProps<T>, "columns"> & {
  idOf: (row: T) => string;
  idLast?: boolean;
  columns: readonly Column<T>[];
}) {
  const id = idColumn(idOf);
  return (
    <DataTable
      {...table}
      // Positioned, so hidden text inside scrolls with the table, never the page.
      className={cn("relative", table.className)}
      columns={
        idLast
          ? [...columns, { ...id, hiddenBelow: "lg" }]
          : [{ ...id, hiddenBelow: "md" }, ...columns]
      }
    />
  );
}

/** The ID column: the id in mono, cut in the middle so both ends tell rows apart; whole on hover. */
export function idColumn<T>(idOf: (row: T) => string): Column<T> {
  return {
    id: "id",
    header: "ID",
    width: "8.5rem",
    className: "whitespace-nowrap",
    cell: (row) => {
      const id = idOf(row);
      return (
        <span title={id} className="font-mono text-xs text-fg-subtle" data-row-id={id}>
          {shortId(id)}
        </span>
      );
    },
  };
}
