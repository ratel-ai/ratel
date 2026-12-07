"use client";

import { type Column, DataTable } from "@ratel/design-system/data-table";
import { useRouter } from "next/navigation";
import { positioned } from "@/components/console/flows/FlowSteps";
import { StepPin } from "@/components/console/flows/StepPin";
import type { FlowShapeView, FlowStepView } from "@/lib/views/flows/model";
import { flowHref } from "@/lib/views/flows/paths";
import { formatCount, formatMs, formatShare } from "@/lib/views/tasks/format";

/** Pins a flow row shows before "+N". */
const ROW_PINS = 4;

type FlowRow = FlowShapeView & { index: number };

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

/** The common flows, one row each; a row opens its steps above (`?flow=<n>`). */
export function FlowsTable({
  projectId,
  shapes,
  selected,
}: {
  projectId: string;
  shapes: readonly FlowShapeView[];
  selected: number;
}) {
  const router = useRouter();
  const rows = shapes.map((shape, index) => ({ ...shape, index }));
  return (
    <DataTable
      caption="Common flows"
      columns={FLOW_COLUMNS}
      rows={rows}
      rowKey={(row) => String(row.index)}
      selectedKey={String(selected)}
      onRowOpen={(row) => router.push(flowHref(projectId, row.index), { scroll: false })}
      density="compact"
    />
  );
}

const STEP_COLUMNS: readonly Column<FlowStepView>[] = [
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
export function StepsTable({ steps }: { steps: readonly FlowStepView[] }) {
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
