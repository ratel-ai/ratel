"use client";

import { buttonVariants } from "@ratel/design-system/button-variants";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { FilterBar, SearchInput } from "@ratel/design-system/filter-bar";
import { EmptyState } from "@ratel/design-system/states";
import { FlaskConical } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { type ReactNode, useState } from "react";
import { wizardHref } from "@/lib/console/sandboxes/create-wizard";
import { type EvalListRow, type EvalsPageModel, filterEvals } from "@/lib/views/evals/evals-page";
import type { DialogData } from "@/lib/views/evals/pages-load";
import { percent } from "@/lib/views/evals/score-chart";
import { EvalDialog } from "./EvalDialog";
import { ScoreChart } from "./ScoreChart";
import { SlotMark } from "./SlotMark";

/** "New eval" of the page's header, for a reader who can edit: the list of the agents and the servers. */
export function NewEvalLink({ projectId, canEdit }: { projectId: string; canEdit: boolean }) {
  if (!canEdit) return null;
  return (
    <Link
      href={wizardHref(projectId, "agent", { goal: "eval" })}
      className={buttonVariants({ variant: "primary" })}
    >
      New eval
    </Link>
  );
}

/**
 * The body of the Evals page (decision `runs-per-eval`): how each eval scores over its runs, one
 * line each, then the evals with four columns. The page draws the header, with
 * `NewEvalLink`; a run starts inside an eval.
 */
export function EvalsList({
  model,
  dialog,
  canEdit,
  children,
}: {
  model: EvalsPageModel;
  dialog: DialogData;
  canEdit: boolean;
  /** A section at the foot of the page (an edition's judge settings). */
  children?: ReactNode;
}) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  // The address opens the dialog of an eval on a sandbox (`newSandboxEvalHref`). Next keeps this page
  // while it is hidden, so a state from the first render would miss a later `?new=1`.
  const pathname = usePathname();
  const params = useSearchParams();
  const open = params.get("new") === "1";
  const sandbox = params.get("sandbox");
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
                description={`An eval tests an agent or an MCP server and scores each answer.${canEdit ? " Use New eval." : ""}`}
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
      {canEdit ? (
        <EvalDialog
          key={open ? `open ${sandbox}` : "closed"}
          projectId={model.projectId}
          dialog={dialog}
          open={open}
          sandbox={sandbox}
          onOpenChange={(next) => {
            if (!next) window.history.replaceState(null, "", pathname);
          }}
        />
      ) : null}
    </>
  );
}
