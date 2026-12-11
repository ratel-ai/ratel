"use client";

import { type Column, DataTable } from "@ratel/design-system/data-table";
import { Pending } from "@ratel/design-system/pending";
import { useRouter } from "next/navigation";
import { useOptimistic, useTransition } from "react";
import { positioned } from "@/components/console/run-steps/RunStepsStrip";
import { StepPin } from "@/components/console/run-steps/StepPin";
import type { RunStepView, SequenceView } from "@/lib/views/run-steps/model";
import { sequenceHref } from "@/lib/views/run-steps/paths";
import { formatCount, formatMs, formatShare } from "@/lib/views/tasks/format";

/** Pins a sequence row shows before "+N". */
const ROW_PINS = 4;

type FlowRow = SequenceView & { index: number };

const FLOW_COLUMNS: readonly Column<FlowRow>[] = [
  {
    id: "steps",
    header: "Steps",
    cell: (row) => (
      <span className="flex min-w-0 items-center gap-1.5">
        {positioned(row.steps.slice(0, ROW_PINS)).map(({ step, id, first }) => (
          <span key={id} className="flex min-w-0 items-center gap-1.5">
            {!first ? (
              <span aria-hidden className="text-fg-subtle">
                →
              </span>
            ) : null}
            <StepPin step={step} />
          </span>
        ))}
        {row.steps.length > ROW_PINS ? (
          <span className="shrink-0 text-xs text-fg-subtle tabular-nums">
            +{row.steps.length - ROW_PINS}
          </span>
        ) : null}
      </span>
    ),
  },
  {
    id: "runs",
    header: "Turns",
    align: "right",
    width: "5rem",
    cell: (row) => formatCount(row.runs),
  },
  {
    id: "conversations",
    header: "Conversations",
    align: "right",
    width: "7.5rem",
    hiddenBelow: "lg",
    cell: (row) => (row.conversations === null ? "—" : formatCount(row.conversations)),
  },
  {
    id: "share",
    header: "Of all turns",
    align: "right",
    width: "6.5rem",
    hiddenBelow: "md",
    cell: (row) => formatShare(row.runShare),
  },
  {
    id: "finish",
    header: "Finish",
    align: "right",
    width: "5.5rem",
    cell: (row) => formatShare(row.finishShare),
  },
  {
    id: "time",
    header: "Typical turn",
    align: "right",
    width: "7rem",
    hiddenBelow: "sm",
    cell: (row) => formatMs(row.medianMs),
  },
];

/** The common sequences, one row each; a row opens its steps above (`&seq=<n>`). */
export function SequencesTable({
  projectId,
  shapes,
  selected,
}: {
  projectId: string;
  shapes: readonly SequenceView[];
  selected: number;
}) {
  const router = useRouter();
  // The sequence opened takes the selection at once; its steps dim while they load.
  const [pending, startTransition] = useTransition();
  const [shown, show] = useOptimistic(selected);
  const rows = shapes.map((shape, index) => ({ ...shape, index }));
  return (
    <>
      <Pending when={pending} reach="region" />
      <DataTable
        caption="Common sequences"
        columns={FLOW_COLUMNS}
        rows={rows}
        rowKey={(row) => String(row.index)}
        selectedKey={String(shown)}
        onRowOpen={(row) =>
          startTransition(() => {
            show(row.index);
            router.push(sequenceHref(projectId, row.index), { scroll: false });
          })
        }
        density="compact"
      />
    </>
  );
}

const STEP_COLUMNS: readonly Column<RunStepView>[] = [
  { id: "step", header: "Step", cell: (step) => <StepPin step={step} /> },
  {
    id: "kind",
    header: "Kind",
    width: "8rem",
    hiddenBelow: "md",
    cell: (step) => <span className="text-fg-muted">{step.kindLabel}</span>,
  },
  {
    id: "calls",
    header: "Calls",
    align: "right",
    width: "5rem",
    cell: (step) => formatCount(step.calls),
  },
  {
    id: "fail",
    header: "Fail",
    align: "right",
    width: "5rem",
    cell: (step) => (
      <span className={step.failures > 0 ? "text-danger" : undefined}>
        {formatShare(step.failureShare)}
      </span>
    ),
  },
  {
    id: "retries",
    header: "Retries",
    align: "right",
    width: "5.5rem",
    cell: (step) => formatCount(step.retries),
  },
  {
    id: "time",
    header: "Typical time",
    align: "right",
    width: "7rem",
    cell: (step) => formatMs(step.medianMs),
  },
  {
    id: "own",
    header: "Own time",
    align: "right",
    width: "6.5rem",
    hiddenBelow: "md",
    cell: (step) => (
      <span className="text-fg-muted">{step.ownMs === null ? "—" : formatMs(step.ownMs)}</span>
    ),
  },
];

/** Every step of every run, busiest first. */
export function StepsTable({ steps }: { steps: readonly RunStepView[] }) {
  return (
    <DataTable
      caption="Every step"
      columns={STEP_COLUMNS}
      rows={steps}
      rowKey={(step) => step.key}
      density="compact"
    />
  );
}
