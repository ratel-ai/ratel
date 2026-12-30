"use client";

import { StatusDot } from "@ratel/design-system/badge";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { Disclosure } from "@ratel/design-system/disclosure";
import { EmptyState } from "@ratel/design-system/states";
import { FlaskConical } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRefreshWhile } from "@/components/console/evals/use-refresh-while";
import { formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type { RunListRow } from "@/lib/views/harness/page-model";

const COLUMNS: readonly Column<RunListRow>[] = [
  {
    id: "name",
    header: "Improves",
    cell: (row) => (
      <Link href={row.href} className="font-medium text-fg hover:underline">
        {row.name}
      </Link>
    ),
  },
  {
    id: "state",
    header: "State",
    width: "15rem",
    cell: (row) => <StatusDot tone={row.state.tone} label={row.state.label} />,
  },
  { id: "method", header: "Method", width: "9rem", cell: (row) => row.method },
  {
    id: "cases",
    header: "Test cases",
    width: "7rem",
    align: "right",
    hiddenBelow: "md",
    cell: (row) => <span className="tabular-nums">{row.testCases ?? "–"}</span>,
  },
  {
    id: "started",
    header: "Started",
    width: "15rem",
    hiddenBelow: "sm",
    cell: (row) => <span className="text-fg-muted">{formatTimestamp(row.createdAt)}</span>,
  },
];

/** The history: the runs of the project, the newest first, closed until a person asks for them. */
export function HarnessRuns({
  runs,
  canStart,
  title = "Runs",
}: {
  runs: RunListRow[];
  canStart: boolean;
  title?: string;
}) {
  const router = useRouter();
  useRefreshWhile(runs.some(({ state }) => state.open));
  return (
    <Disclosure title={title} hint={String(runs.length)}>
      <DataTable
        caption="Harness runs"
        columns={COLUMNS}
        rows={runs}
        rowKey={(row) => row.id}
        onRowOpen={(row) => router.push(row.href)}
        empty={
          <EmptyState
            icon={FlaskConical}
            title="No run yet"
            description={`A run learns from your newest traces and publishes nothing.${canStart ? " Choose the part to improve and start one." : ""}`}
          />
        }
      />
    </Disclosure>
  );
}
