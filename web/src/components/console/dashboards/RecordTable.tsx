"use client";

import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { Skeleton } from "@ratel/design-system/states";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { RelativeTime, ToolBadges } from "@/components/console/traces/cells";
import { RunPanel } from "@/components/console/traces/RunPanel";
import { runColumns } from "@/components/console/traces/run-columns";
import { fetchRunSummary } from "@/components/console/traces/run-summary-client";
import { spanColumns } from "@/components/console/traces/span-columns";
import { SessionListPanel } from "@/components/console/traces-sessions/SessionListView";
import { sessionColumns } from "@/components/console/traces-sessions/session-columns";
import type { SqlResult } from "@/lib/synthesis/metrics/query";
import type { RqlEntity, RqlLink } from "@/lib/synthesis/rql/domain/result-shape";
import { costLabel } from "@/lib/synthesis/traces/v2/cost-label";
import { TURN_NOUN } from "@/lib/synthesis/traces/v2/run-noun";
import {
  cellHref,
  type RecordLayout,
  type ResultRow,
  recordKey,
  spanRecordKey,
} from "@/lib/views/dashboards/result-table";
import { fetchSessionPanelChat } from "@/lib/views/session-chat/panel-client";
import { fetchRecords, type LoadRecords } from "@/lib/views/traces/records";
import {
  NoValue,
  ResultFrame,
  ResultValue,
  type ResultView,
  resultRowKey,
  useResultRows,
  valueColumn,
} from "./ResultTable";
import { useRecords } from "./use-records";

const NOUN: Readonly<Record<RqlEntity["kind"], string>> = {
  trace: TURN_NOUN.lowerMany,
  session: "sessions",
  span: "spans",
};

interface RecordTableProps {
  projectId: string;
  result: SqlResult;
  entity: RqlEntity;
  layout: RecordLayout;
  label: string;
  fill: boolean;
  /** The records route unless a test stubs it. */
  load?: LoadRecords;
}

/**
 * The rows of an RQL query that are one trace, session or span each, in the columns of the Traces
 * list of that record. The query decides the rows, their order and its own columns; the rest of
 * the record is read by id for the shown page. A row opens what it opens in Traces: the Panel of a
 * turn or a session, or the trace of a span at that span.
 */
export function RecordTable(props: RecordTableProps) {
  const { projectId, result, entity, layout, load = fetchRecords } = props;
  const router = useRouter();
  const view = useResultRows(result);
  const { records, retry } = useRecords(projectId, result, entity, view.rows, load);
  // A Panel belongs to the rows it opened from: other rows (a sort, a page, a run) close it.
  const [open, setOpen] = useState<{ from: ResultView["rows"]; id: string } | null>(null);
  const openId = open?.from === view.rows ? open.id : null;
  const setOpenId = (id: string | null) => setOpen(id === null ? null : { from: view.rows, id });
  // Only the browser draws this table (`SqlBody`), so there is one clock.
  const [now] = useState(() => new Date().toISOString());
  const found = typeof records === "string" ? null : records;
  const problem = records === "failed" ? "all" : null;
  const list = {
    ...props,
    view,
    now,
    openId,
    onClose: () => setOpenId(null),
    retry,
    loading: records === "loading",
  };

  /** The full page of a row. */
  const visit = ({ cells }: ResultRow) => {
    const [link, column]: [RqlLink, number] =
      entity.kind === "span"
        ? [{ to: "span", trace: entity.traceId }, entity.spanId]
        : [{ to: entity.kind }, entity.id];
    const href =
      cellHref(projectId, link, cells, column) ??
      // A span with no id of its own opens its trace.
      cellHref(projectId, result.shape?.columns[layout.id]?.link, cells, layout.id);
    if (href) router.push(href);
  };

  switch (entity.kind) {
    case "trace": {
      const read = found?.kind === "trace" ? found : null;
      const rows = withRecords(view.rows, entity, read?.rows, (run) => run.id);
      return (
        <>
          <RecordList
            {...list}
            rows={rows}
            columns={runColumns({ now })}
            unpriced={(run) => run.unpricedCalls ?? 0}
            problem={read?.detailsUnavailable ? "details" : problem}
            onOpen={({ cells }) => setOpenId(recordKey(entity, cells))}
          />
          <RunPanel
            projectId={projectId}
            openId={openId}
            rows={recordsOf(rows)}
            now={now}
            traceHref={(id) => cellHref(projectId, { to: "trace" }, [id], 0) ?? ""}
            loadSummary={fetchRunSummary}
            onOpen={setOpenId}
            onClose={() => setOpenId(null)}
            profile={read?.profile ?? null}
          />
        </>
      );
    }
    case "session": {
      const read = found?.kind === "session" ? found : null;
      const rows = withRecords(view.rows, entity, read?.rows, (session) => session.id);
      return (
        <>
          <RecordList
            {...list}
            rows={rows}
            columns={sessionColumns({ now, emptyMessage: read?.emptyMessage })}
            problem={problem}
            // The Panel shows a session of the list only.
            onOpen={(row) => (row.record ? setOpenId(row.record.id) : visit(row))}
          />
          <SessionListPanel
            projectId={projectId}
            rows={recordsOf(rows)}
            openId={openId}
            loadChat={fetchSessionPanelChat}
            onOpen={setOpenId}
            onClose={() => setOpenId(null)}
            askNote={read?.askNote}
            asRuns={read?.asRuns}
          />
        </>
      );
    }
    case "span":
      return (
        <RecordList
          {...list}
          rows={withRecords(
            view.rows,
            entity,
            found?.kind === "span" ? found.rows : undefined,
            spanRecordKey,
          )}
          columns={spanColumns({ now })}
          unpriced={(span) => (span.unpriced ? 1 : 0)}
          problem={problem}
          onOpen={visit}
        />
      );
  }
}

/** A row of the query with its record, or null: not read (yet), or not in the project. */
interface RecordRow<T> extends ResultRow {
  record: T | null;
}

/** The rows as the query gives them, each with its record. The records come in no order. */
function withRecords<T>(
  rows: readonly ResultRow[],
  entity: RqlEntity,
  records: readonly T[] | undefined,
  keyOf: (record: T) => string,
): RecordRow<T>[] {
  const byKey = new Map(records?.map((record) => [keyOf(record), record]));
  return rows.map((row) => ({
    ...row,
    record: byKey.get(recordKey(entity, row.cells) ?? "") ?? null,
  }));
}

/** The records a Panel steps through, each once. */
function recordsOf<T>(rows: readonly RecordRow<T>[]): T[] {
  return [...new Set(rows.flatMap(({ record }) => (record ? [record] : [])))];
}

/** The rows under the columns of their Traces list, then the query's other columns. */
function RecordList<T>({
  projectId,
  result,
  entity,
  layout,
  label,
  fill,
  view,
  openId,
  rows,
  columns: standard,
  unpriced = () => 0,
  now,
  loading,
  problem,
  retry,
  onOpen,
  onClose,
}: RecordTableProps & {
  view: ResultView;
  now: string;
  openId: string | null;
  rows: readonly RecordRow<T>[];
  columns: readonly Column<T>[];
  /** The model calls of a record that have no price: its cost says so, as in Traces. */
  unpriced?: (record: T) => number;
  loading: boolean;
  /** What did not load: the records, or their tools and asks. */
  problem: "all" | "details" | null;
  retry: () => void;
  onOpen: (row: RecordRow<T>) => void;
  onClose: () => void;
}) {
  const own = (index: number) => valueColumn({ projectId, result, index, view });
  const idName = result.columns[layout.id]?.name;
  const idHeader = (usual: ReactNode) =>
    idName === "trace_id" || idName === "session_id" ? usual : idName;
  // A span's table names its trace in a column of its own; the others end with the ID.
  const idPlace = entity.kind === "span" ? "run" : "id";

  /** A column of the Traces list: the query's value where it selects it, else the record's. */
  const listColumn = (column: Column<T>): Column<RecordRow<T>> => {
    const index = column.id === idPlace ? layout.id : layout.standard[column.id];
    if (index === undefined)
      return {
        ...column,
        sortHref: undefined,
        onSort: undefined,
        cell: ({ record }) =>
          record ? column.cell(record) : loading ? <LoadingValue /> : <NoValue />,
      };
    return {
      ...column,
      ...own(index),
      header: column.id === idPlace ? idHeader(column.header) : column.header,
      className: column.className,
      align: column.align,
      // A column the query asks for shows on every screen.
      hiddenBelow: undefined,
      cell: ({ cells, record }) => {
        const value = cells[index];
        if (column.id === "started" && typeof value === "string")
          return <RelativeTime value={value} now={now} />;
        if (column.id === "tools" && Array.isArray(value) && value.length > 0)
          return <ToolBadges tools={value.map(String)} max={1} />;
        const calls = column.id === "cost" && record ? unpriced(record) : 0;
        if (calls > 0 && (value === null || typeof value === "number"))
          return costLabel(value, calls);
        return <ResultValue projectId={projectId} result={result} cells={cells} index={index} />;
      },
    };
  };

  // The column that says what the record is keeps room to read when the query adds others beside it.
  const roomy = (column: Column<RecordRow<T>>) =>
    column.className?.includes("w-full")
      ? { ...column, className: cn(column.className, "min-w-72") }
      : column;

  // No row has a record (a tool call of the SDK has no span): the query's own columns say more.
  const plain = !loading && problem !== "all" && rows.every(({ record }) => record === null);
  const columns = plain
    ? result.columns.map((_, index) => own(index))
    : [
        ...standard.map(listColumn).map(roomy),
        ...layout.extra.map(own),
        ...(idPlace === "id" ? [{ ...own(layout.id), header: idHeader("ID") }] : []),
      ];
  const open = rows.find(({ cells }) => openId !== null && recordKey(entity, cells) === openId);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape from a row, whatever control has the focus.
    <div
      className="contents"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || openId === null) return;
        // The Panel alone closes, not also the widget around the table.
        event.preventDefault();
        onClose();
      }}
    >
      <ResultFrame view={view} fill={fill}>
        {problem ? (
          <p role="status" className="flex min-h-8 items-center gap-2 text-ui text-fg-muted">
            {problem === "all"
              ? `The columns of the ${NOUN[entity.kind]} list did not load. The values of the query are here.`
              : `Tools and asks did not load for these ${NOUN[entity.kind]}.`}
            <Button type="button" variant="ghost" size="sm" onClick={retry}>
              Try again
            </Button>
          </p>
        ) : null}
        <DataTable
          caption={label}
          className="relative"
          rows={rows}
          rowKey={resultRowKey}
          onRowOpen={onOpen}
          selectedKey={open ? resultRowKey(open) : null}
          sort={view.sort}
          columns={columns}
        />
      </ResultFrame>
    </div>
  );
}

function LoadingValue() {
  return (
    <>
      <span className="sr-only">Loading</span>
      <Skeleton className="h-3 w-12" />
    </>
  );
}
