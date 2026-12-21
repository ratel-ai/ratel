"use client";

import { Button } from "@ratel/design-system/button";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { FilterBar, SearchInput } from "@ratel/design-system/filter-bar";
import { EmptyState } from "@ratel/design-system/states";
import { FlaskConical } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { type EvalListRow, type EvalsPageModel, filterEvals } from "@/lib/views/evals/evals-page";
import type { DialogData } from "@/lib/views/evals/pages-load";
import { percent } from "@/lib/views/evals/score-chart";
import { EvalDialog } from "./EvalDialog";
import { ScoreChart } from "./ScoreChart";
import { SlotMark } from "./SlotMark";

/**
 * "New eval", in the Evals page's header: the button and the dialog it opens. `openNew` opens it
 * at once (the old address of the new-eval page).
 */
export function NewEvalButton({
  projectId,
  dialog,
  openNew,
}: {
  projectId: string;
  dialog: DialogData;
  openNew: boolean;
}) {
  const [open, setOpen] = useState(openNew);
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        New eval
      </Button>
      <EvalDialog
        key={open ? "open" : "closed"}
        projectId={projectId}
        dialog={dialog}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}

/**
 * The Evals page's body (decision `runs-per-eval`): how each eval scores over its runs, one line
 * each, then the evals with four columns. The page draws the header, with `NewEvalButton`; a run
 * starts inside an eval.
 */
export function EvalsList({
  model,
  canEdit,
  children,
}: {
  model: EvalsPageModel;
  canEdit: boolean;
  /** A section at the foot of the page (an edition's judge settings). */
  children?: ReactNode;
}) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const rows = filterEvals(model.rows, search);
  const columns: Column<EvalListRow>[] = [
    {
      id: "name",
      header: "Name",
      cell: (row) => (
        <span className="flex items-center gap-2">
          <SlotMark slot={row.slot} />
          <Link href={row.href} className="font-medium text-fg hover:underline">
            {row.name}
          </Link>
        </span>
      ),
    },
    {
      id: "cases",
      header: "Cases",
      width: "11rem",
      align: "right",
      cell: (row) => <span className="text-fg-muted tabular-nums">{row.cases}</span>,
    },
    {
      id: "scorers",
      header: "Scorers",
      width: "7rem",
      align: "right",
      cell: (row) => <span className="tabular-nums">{row.scorers}</span>,
    },
    {
      id: "baseline",
      header: "Baseline score",
      width: "9rem",
      align: "right",
      cell: (row) =>
        row.baselineScore === null ? (
          <span className="text-fg-faint">No baseline</span>
        ) : (
          <span className="tabular-nums">{percent(row.baselineScore)}</span>
        ),
    },
  ];
  return (
    <>
      <ScoreChart
        chart={model.chart}
        label="Score of each eval"
        emptyTitle="No run yet"
        emptyDescription="A line shows the score of an eval over its runs. Open an eval and start a run."
      />
      <div className="flex flex-col gap-3">
        <FilterBar
          search={
            <SearchInput
              value={search}
              onValueChange={setSearch}
              placeholder="Filter evals"
              label="Filter evals"
            />
          }
        />
        <DataTable
          caption="Evals"
          columns={columns}
          rows={rows}
          rowKey={(row) => row.evalId}
          onRowOpen={(row) => router.push(row.href)}
          empty={
            model.rows.length === 0 ? (
              <EmptyState
                icon={FlaskConical}
                title="No eval yet"
                description={`An eval runs a dataset on a sandbox and scores each answer.${canEdit ? " Use New eval." : ""}`}
              />
            ) : (
              <EmptyState
                icon={FlaskConical}
                title="No eval matches"
                description="Change the filter."
              />
            )
          }
        />
      </div>
      {children}
    </>
  );
}
