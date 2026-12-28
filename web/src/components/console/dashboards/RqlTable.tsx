"use client";

import { Skeleton } from "@ratel/design-system/states";
import dynamic from "next/dynamic";
import type { SqlResult } from "@/lib/synthesis/metrics/query";
import { recordLayout } from "@/lib/views/dashboards/result-table";
import { sqlResultNotes } from "@/lib/views/dashboards/sql-chart";
import { ResultNotes } from "./ResultNotes";
import { ResultTable } from "./ResultTable";

/**
 * In a chunk of its own, with the Panels of Traces: only a query whose rows are records loads it.
 * The browser alone draws it: its columns are read after the page, and its times are relative.
 */
const RecordTable = dynamic(() => import("./RecordTable").then((module) => module.RecordTable), {
  ssr: false,
  loading: () => <Skeleton className="h-40 w-full" />,
});

/**
 * The rows of an RQL query as a table, with its notes: the Traces list of the traces, sessions or
 * spans they are where there is room for it (`records`), else their values. The MCP App views
 * draw a table of their own (`mcp-apps/shell/shims/rql-table.tsx`).
 */
export function RqlTable({
  records,
  reason,
  ...table
}: {
  projectId: string;
  result: SqlResult;
  label: string;
  fill: boolean;
  records: boolean;
  /** Why the rows are a table, when the widget asks for another chart. */
  reason: string | null;
}) {
  const entity = records ? table.result.shape?.entity : null;
  const layout = entity ? recordLayout(table.result) : null;
  return (
    <>
      {entity && layout ? (
        <RecordTable {...table} entity={entity} layout={layout} />
      ) : (
        <ResultTable {...table} />
      )}
      <ResultNotes
        notes={[...(reason ? [reason] : []), ...sqlResultNotes(table.result, { sortable: true })]}
      />
    </>
  );
}
