"use client";

import { cn } from "@ratel/design-system/cn";
import { SegmentedControl } from "@ratel/design-system/tabs";
import { usePathname, useSearchParams } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { formatDuration, formatInteger, formatMoney } from "@/lib/synthesis/traces/v2/format";
import {
  parseTracesWindow,
  SUMMARY_SCOPE_LIST,
  SUMMARY_SCOPE_PARAM,
  TRACES_WINDOW_LABEL,
  TRACES_WINDOW_PARAM,
  TRACES_WINDOWS,
  type TracesTab,
  type TracesTabSummary,
  type TracesWindow,
  withTracesWindow,
} from "@/lib/synthesis/traces-sessions/timeframe";
import { MiniVolume } from "./MiniVolume";

/** A tab's summary as the tab holds it: loading until the first answer arrives. */
export type TabSummaryState =
  | TracesTabSummary
  | { status: "loading"; tab: TracesTab; window: TracesWindow | null };

const SHORT_LABEL: Readonly<Record<TracesWindow, string>> = {
  "24h": "24 hours",
  "7d": "7 days",
  "30d": "30 days",
};
const TAB_LABEL: Readonly<Record<TracesTab, string>> = {
  sessions: "Sessions",
  spans: "Spans",
  logs: "Logs",
};
/** What the chart counts, and what it calls the red part. */
const VOLUME_UNIT: Readonly<Record<TracesTab, { unit: string; errors: string }>> = {
  sessions: { unit: "sessions", errors: "failed" },
  spans: { unit: "spans", errors: "errors" },
  logs: { unit: "logs", errors: "errors" },
};
/** Kinds and levels shown by name; the rest are counted in the total. */
const TOP_GROUPS = 3;

/** The list's time parameters the summary forwards with `?scope=list`. */
const LIST_RANGE_PARAMS = ["range", "from", "to"] as const;

/**
 * The summary at the top of a Traces tab (RC-331):
 * a timeframe and that tab's own numbers and volume. The timeframe lives in
 * `?window=` and changes in place (a history update, not a navigation), so
 * the tab's list under it is not read again. With `timeControl` (RTL-25: Spans
 * and Logs), the summary reads the list's own range instead, and that control,
 * the list's time window, takes the timeframe's place: the tab has one time control.
 */
export function TabSummary({
  projectId,
  tab,
  timeControl,
}: {
  projectId: string;
  tab: TracesTab;
  /** The list's time window control; absent, the summary has its own `?window=` timeframe. */
  timeControl?: ReactNode;
}) {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const listScoped = timeControl !== undefined;
  const window = listScoped ? null : parseTracesWindow(searchParams.getAll(TRACES_WINDOW_PARAM));
  const timeQuery = listScoped ? listRangeQuery(searchParams) : `${TRACES_WINDOW_PARAM}=${window}`;
  // The answer is kept with the window it was read for: a new window reads as loading until its own answer arrives.
  const key = `${projectId}:${tab}:${timeQuery}`;
  const [loaded, setLoaded] = useState<{ key: string; state: TabSummaryState } | null>(null);
  const state: TabSummaryState =
    loaded?.key === key ? loaded.state : { status: "loading", tab, window };

  useEffect(() => {
    const controller = new AbortController();
    const key = `${projectId}:${tab}:${timeQuery}`;
    fetch(`/api/projects/${encodeURIComponent(projectId)}/traces/summary?tab=${tab}&${timeQuery}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        const body = (await response.json()) as { ok: boolean; data?: TracesTabSummary };
        setLoaded({
          key,
          state:
            response.ok && body.ok && body.data
              ? body.data
              : { status: "unavailable", tab, window },
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        console.error("traces tab summary read failed", error);
        setLoaded({ key, state: { status: "unavailable", tab, window } });
      });
    return () => controller.abort();
  }, [projectId, tab, timeQuery, window]);

  return (
    <TabSummaryView
      state={state}
      timeControl={timeControl}
      onWindowChange={(next) => {
        // In place: Next keeps useSearchParams in step with history updates, and the page is not re-rendered.
        globalThis.history.replaceState(
          null,
          "",
          `${pathname}${withTracesWindow(searchParams.toString(), next)}`,
        );
      }}
    />
  );
}

/** The summary as drawn, for a given state. */
export function TabSummaryView({
  state,
  onWindowChange,
  timeControl,
}: {
  state: TabSummaryState;
  onWindowChange: (window: TracesWindow) => void;
  /** The list's time window control, in the timeframe's place. */
  timeControl?: ReactNode;
}) {
  const { unit, errors } = VOLUME_UNIT[state.tab];
  return (
    <SummaryCard
      label={`${TAB_LABEL[state.tab]} summary`}
      tab={state.tab}
      window={state.window ?? undefined}
      scope={state.window === null ? "list" : undefined}
      time={
        state.window === null ? (
          timeControl
        ) : (
          <>
            {/* The picked timeframe says it on screen. */}
            <h2 className="sr-only">{TRACES_WINDOW_LABEL[state.window]}</h2>
            <SegmentedControl
              label="Timeframe"
              value={state.window}
              onValueChange={onWindowChange}
              options={TRACES_WINDOWS.map((window) => ({
                value: window,
                label: SHORT_LABEL[window],
              }))}
            />
          </>
        )
      }
      numbers={<Numbers state={state} />}
      chart={
        state.status === "ok" ? (
          <MiniVolume model={state.volume} unit={unit} errorLabel={errors} className="min-w-60" />
        ) : null
      }
    />
  );
}

/**
 * The summary card every Traces tab shares (RTL-25; RC-752: Turns too): the time control on top
 * of the numbers, left of the histogram. The same places on each tab, whatever fills them.
 */
export function SummaryCard({
  label,
  tab,
  window,
  scope,
  time,
  numbers,
  chart,
}: {
  label: string;
  tab: string;
  /** The preset timeframe shown, for `data-window`. */
  window?: string;
  /** `list`: the numbers are the list's own window (`data-summary-scope`). */
  scope?: "list";
  /** The tab's time control. */
  time: ReactNode;
  /** The tab's numbers, or what it says when they are not there. */
  numbers: ReactNode;
  /** The histogram; null while there is none. */
  chart: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      data-tab-summary={tab}
      data-window={window}
      data-summary-scope={scope}
      className="flex flex-col gap-4 rounded-lg border border-line bg-raised p-4 shadow-card lg:min-h-36 lg:flex-row lg:items-stretch lg:gap-10"
    >
      <div
        // One width on every tab, so the histogram starts at the same place on each.
        className="flex shrink-0 flex-col justify-between gap-4 lg:w-[28rem]"
        data-summary-side
      >
        <div className="flex flex-wrap items-center gap-2 self-start" data-summary-time>
          {time}
        </div>
        {numbers}
      </div>
      <div className="flex min-w-0 flex-1 flex-col justify-end" data-summary-chart>
        {chart}
      </div>
    </section>
  );
}

function Numbers({ state }: { state: TabSummaryState }): ReactNode {
  const named =
    state.window === null ? "this window" : TRACES_WINDOW_LABEL[state.window].toLowerCase();
  if (state.status === "loading") {
    return (
      <p
        className="flex min-h-13 items-center text-ui text-fg-subtle"
        aria-busy="true"
        data-summary-state="loading"
      >
        Reading {named}…
      </p>
    );
  }
  if (state.status === "unavailable") {
    return (
      <p
        className="flex min-h-13 items-center text-ui text-fg-subtle"
        data-summary-state="unavailable"
      >
        The numbers for {named} are not available right now. The list below still works.
      </p>
    );
  }
  return <SummaryNumbers figures={figures(state)} />;
}

/** A summary's numbers, in one row that wraps. */
export function SummaryNumbers({ figures }: { figures: ReactNode }) {
  return (
    <dl className="flex flex-wrap items-end gap-x-7 gap-y-2" data-summary-state="ok">
      {figures}
    </dl>
  );
}

/** One number of a summary, with an optional quiet line under it. */
export function SummaryFigure({
  label,
  value,
  hint,
  danger,
  lead,
}: {
  label: string;
  value: string;
  hint?: ReactNode;
  danger?: boolean;
  /** The one number the tab is about, in the pixel face. */
  lead?: boolean;
}) {
  return (
    <div className="flex flex-col" data-figure={label}>
      <dt className="text-xs text-fg-subtle">{label}</dt>
      <dd
        className={cn(
          lead ? "numeral" : "text-base leading-8 font-medium tabular-nums",
          danger ? "text-danger" : "text-fg",
        )}
      >
        {value}
      </dd>
      {hint ? <dd className="text-xs text-fg-subtle tabular-nums">{hint}</dd> : null}
    </div>
  );
}

function figures(state: TracesTabSummary & { status: "ok" }): ReactNode {
  if (state.tab === "sessions") {
    return (
      <>
        <SummaryFigure label="Sessions" value={formatInteger(state.sessions)} lead />
        <SummaryFigure
          label="Failed"
          value={formatInteger(state.failed)}
          danger={state.failed > 0}
        />
        <SummaryFigure
          label="Typical duration"
          value={state.typicalDurationMs === null ? "–" : formatDuration(state.typicalDurationMs)}
        />
        <SummaryFigure label="Cost" value={formatMoney(state.costUsd)} />
      </>
    );
  }
  if (state.tab === "spans") {
    return (
      <>
        <SummaryFigure label="Spans" value={formatInteger(state.spans)} lead />
        <SummaryFigure
          label="Errors"
          value={formatInteger(state.errors)}
          danger={state.errors > 0}
        />
        <SummaryFigure
          label="p50"
          value={state.p50DurationMs === null ? "–" : formatDuration(state.p50DurationMs)}
        />
        <SummaryFigure
          label="p95"
          value={state.p95DurationMs === null ? "–" : formatDuration(state.p95DurationMs)}
        />
        <Groups
          label="By kind"
          groups={state.kinds.map((row) => ({ name: row.kind, count: row.count }))}
        />
      </>
    );
  }
  return (
    <>
      <SummaryFigure label="Logs" value={formatInteger(state.logs)} lead />
      <SummaryFigure label="Errors" value={formatInteger(state.errors)} danger={state.errors > 0} />
      <Groups
        label="By level"
        groups={state.levels.map((row) => ({
          name: row.level,
          count: row.count,
          danger: row.level === "error" || row.level === "fatal",
        }))}
      />
    </>
  );
}

function Groups({
  label,
  groups,
}: {
  label: string;
  groups: { name: string; count: number; danger?: boolean }[];
}) {
  return (
    <div className="flex flex-col" data-figure={label}>
      <dt className="text-xs text-fg-subtle">{label}</dt>
      <dd className="flex min-h-7 flex-wrap items-baseline gap-x-3 text-ui text-fg-muted">
        {groups.length === 0 ? <span>–</span> : null}
        {groups.slice(0, TOP_GROUPS).map((group) => (
          <span key={group.name}>
            {group.name}{" "}
            <span
              className={
                group.danger
                  ? "font-medium text-danger tabular-nums"
                  : "font-medium text-fg tabular-nums"
              }
            >
              {formatInteger(group.count)}
            </span>
          </span>
        ))}
        {groups.length > TOP_GROUPS ? <span>+{groups.length - TOP_GROUPS} more</span> : null}
      </dd>
    </div>
  );
}

/** The list's `range`, `from` and `to`, with `scope=list`: the summary reads the list's own window. */
function listRangeQuery(searchParams: URLSearchParams): string {
  const query = new URLSearchParams({ [SUMMARY_SCOPE_PARAM]: SUMMARY_SCOPE_LIST });
  for (const name of LIST_RANGE_PARAMS) {
    const value = searchParams.get(name);
    if (value !== null) query.set(name, value);
  }
  return query.toString();
}
