import { StatusDot } from "@ratel/design-system/badge";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { formatPercent, formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type { LiveRate, LiveRow, LiveView } from "@/lib/views/harness/page-model";

function rateCell({ rate, runs }: LiveRate) {
  return (
    <span className="tabular-nums">
      {rate === null ? "Not known" : formatPercent(rate)}
      {runs === null ? null : (
        <span className="text-fg-subtle"> of {runs === 1 ? "1 run" : `${runs} runs`}</span>
      )}
    </span>
  );
}

const COLUMNS: readonly Column<LiveRow>[] = [
  { id: "name", header: "Pass rate", cell: ({ name }) => <span className="text-fg">{name}</span> },
  { id: "before", header: "Before", align: "right", cell: ({ before }) => rateCell(before) },
  { id: "after", header: "After", align: "right", cell: ({ after }) => rateCell(after) },
];

/** What the candidate does after its ship, beside what the eval predicted. */
export function LiveResult({ live }: { live: LiveView }) {
  return (
    <>
      <p className="text-ui" data-live={live.tone}>
        <StatusDot tone={live.tone} label={live.message} />
      </p>
      {live.shippedAt ? (
        <p className="text-ui text-fg-muted">
          {live.what}, live since {formatTimestamp(live.shippedAt)}
        </p>
      ) : null}
      {live.rows.length > 0 ? (
        <DataTable
          caption="Predicted and measured pass rate"
          columns={COLUMNS}
          rows={live.rows}
          rowKey={({ id }) => id}
        />
      ) : null}
    </>
  );
}
