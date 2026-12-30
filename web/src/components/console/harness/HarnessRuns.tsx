"use client";

import { StatusDot } from "@ratel/design-system/badge";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { EmptyState } from "@ratel/design-system/states";
import { FlaskConical } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRefreshWhile } from "@/components/console/evals/use-refresh-while";
import { formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type { RunAdvice } from "@/lib/views/harness/advice";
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

const ADVICE = {
  no_run: { tone: "neutral", label: "No run yet" },
  worth_it: { tone: "success", label: "A new run is worth it" },
  wait: { tone: "neutral", label: "Nothing new, wait" },
} as const;

/** The runs of the project, the newest first, under the advice about the next one. */
export function HarnessRuns({
  runs,
  advice,
  canStart,
}: {
  runs: RunListRow[];
  advice: RunAdvice;
  canStart: boolean;
}) {
  const router = useRouter();
  useRefreshWhile(runs.some(({ state }) => state.open));
  return (
    <div className="flex flex-col gap-4">
      {runs.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" data-run-advice="">
          <StatusDot {...ADVICE[advice.state]} />
          <span className="text-fg-muted">{advice.reason}</span>
        </div>
      ) : null}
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
            description={`A run learns from your newest traces and publishes nothing.${canStart ? " Use Start a run." : ""}`}
          />
        }
      />
    </div>
  );
}
