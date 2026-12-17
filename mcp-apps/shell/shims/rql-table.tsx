import { DataTable } from "@ratel/design-system/data-table";
import { ResultNotes } from "@/components/console/dashboards/ResultNotes";
import type { SqlResult } from "@/lib/synthesis/metrics/query";
import { sqlResultNotes } from "@/lib/views/dashboards/sql-chart";

/**
 * The rows of an RQL widget in a view: plain cells. The console's table (`RqlTable`) sorts, pages,
 * links to pages and reads the records of the rows, which a view has no request for.
 */
export function RqlTable({
  result,
  label,
  reason,
}: {
  result: SqlResult;
  label: string;
  reason: string | null;
}) {
  return (
    <>
      <DataTable
        caption={label}
        density="compact"
        rows={result.rows.map((cells, index) => ({ index, cells }))}
        rowKey={({ index }) => String(index)}
        columns={result.columns.map(({ name, type }, column) => ({
          id: `${column}`,
          header: name,
          className: "max-w-0 truncate",
          ...(NUMERIC_TYPES.includes(type) ? { align: "right" as const } : {}),
          cell: ({ cells }: { cells: unknown[] }) => cellText(cells[column]),
        }))}
      />
      <ResultNotes notes={[...(reason ? [reason] : []), ...sqlResultNotes(result)]} />
    </>
  );
}

const NUMERIC_TYPES: readonly string[] = ["number", "integer"];
const NUMBER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") return NUMBER.format(value);
  if (typeof value === "string" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}
