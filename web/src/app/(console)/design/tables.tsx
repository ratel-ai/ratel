"use client";

import { Badge } from "@ratel/design-system/badge";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { IntentPin, TaskPin, ToolPin } from "@ratel/design-system/entity";
import type { TableSort } from "@ratel/design-system/table-model";
import { useState } from "react";
import { GallerySection, Specimen, State } from "./specimen";

type ToolRow = {
  id: string;
  tool: string;
  kind: "tool" | "skill";
  task: string;
  slot: "chart-1" | "chart-5" | "chart-4" | null;
  calls: number;
  failRate: number;
  missing?: boolean;
};

const ROWS: readonly ToolRow[] = [
  {
    id: "1",
    tool: "search_docs",
    kind: "tool",
    task: "Find a page",
    slot: "chart-1",
    calls: 4812,
    failRate: 0.021,
  },
  {
    id: "2",
    tool: "create_ticket",
    kind: "tool",
    task: "Open a ticket",
    slot: "chart-5",
    calls: 1290,
    failRate: 0.084,
  },
  {
    id: "3",
    tool: "refund-policy",
    kind: "skill",
    task: "Ask for a refund",
    slot: "chart-4",
    calls: 733,
    failRate: 0.003,
  },
  {
    id: "4",
    tool: "lookup_order",
    kind: "tool",
    task: "Track an order",
    slot: null,
    calls: 402,
    failRate: 0.12,
  },
  {
    id: "5",
    tool: "send_sms",
    kind: "tool",
    task: "Track an order",
    slot: null,
    calls: 0,
    failRate: 0,
    missing: true,
  },
];

const COLUMNS: readonly Column<ToolRow>[] = [
  {
    id: "tool",
    header: "Tool",
    width: "40%",
    cell: (row) => <ToolPin name={row.tool} kind={row.kind} href="#" missing={row.missing} />,
  },
  {
    id: "task",
    header: "Task",
    cell: (row) => <TaskPin name={row.task} slot={row.slot} href="#" />,
    hiddenBelow: "md",
  },
  {
    id: "calls",
    header: "Calls",
    align: "right",
    cell: (row) => row.calls.toLocaleString("en-US"),
    defaultDirection: "desc",
  },
  {
    id: "fail",
    header: "Fail rate",
    align: "right",
    cell: (row) =>
      row.failRate >= 0.1 ? (
        <Badge tone="danger">{percent(row.failRate)}</Badge>
      ) : (
        percent(row.failRate)
      ),
  },
];

/** One table look for each list, and the entity names it carries. */
export function TablesGallery() {
  return (
    <GallerySection id="tables" title="Tables and entities">
      <Tables />
      <Specimen name="Entity pins">
        <State label="ToolPin">
          <ToolPin name="search_docs" href="#" />
        </State>
        <State label="ToolPin, skill">
          <ToolPin name="refund-policy" kind="skill" href="#" />
        </State>
        <State label="ToolPin, missing">
          <ToolPin name="send_sms" missing />
        </State>
        <State label="TaskPin, slots">
          <div className="flex flex-wrap gap-3">
            <TaskPin name="Find a page" slot="chart-1" href="#" />
            <TaskPin name="Open a ticket" slot="chart-5" href="#" />
            <TaskPin name="Ask for a refund" slot="chart-4" href="#" />
            <TaskPin name="Track an order" slot={null} href="#" />
          </div>
        </State>
        <State label="IntentPin">
          <IntentPin name="Cancel my subscription" href="#" />
        </State>
      </Specimen>
    </GallerySection>
  );
}

function Tables() {
  const [sort, setSort] = useState<TableSort>({ id: "calls", direction: "desc" });
  const [selected, setSelected] = useState<string | null>("2");
  const sorted = [...ROWS].sort((a, b) => {
    const delta = sort.id === "fail" ? a.failRate - b.failRate : a.calls - b.calls;
    return sort.direction === "asc" ? delta : -delta;
  });
  const columns = COLUMNS.map((column) =>
    column.align === "right"
      ? {
          ...column,
          onSort: (direction: TableSort["direction"]) => setSort({ id: column.id, direction }),
        }
      : column,
  );
  return (
    <>
      <Specimen name="DataTable">
        <div className="w-full">
          <DataTable
            caption="Tools by calls"
            columns={columns}
            rows={sorted}
            rowKey={(row) => row.id}
            sort={sort}
            selectedKey={selected}
            onRowOpen={(row) => setSelected(row.id)}
          />
        </div>
      </Specimen>
      <Specimen name="DataTable states">
        <State label="compact">
          <DataTable
            caption="Tools, compact"
            columns={COLUMNS}
            rows={ROWS.slice(0, 3)}
            rowKey={(row) => row.id}
            density="compact"
          />
        </State>
        <State label="loading">
          <DataTable
            caption="Tools, loading"
            columns={COLUMNS}
            rows={[]}
            rowKey={(row) => row.id}
            loading
          />
        </State>
        <State label="empty">
          <DataTable
            caption="Tools, empty"
            columns={COLUMNS}
            rows={[]}
            rowKey={(row) => row.id}
            empty={<p className="px-4 py-3 text-ui text-fg-muted">No tool calls in this window.</p>}
          />
        </State>
      </Specimen>
    </>
  );
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}
