import {
  type BoundReadDb,
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { getLogger } from "@/lib/platform/logger";
import { loadOrFallback, type ResilientReadDeps } from "@/lib/platform/resilient-read";
import { reportServerException } from "@/lib/platform/telemetry";
import { formatSpanKind } from "@/lib/synthesis/traces/format";
import {
  type HistoryDays,
  limitTimeWindow,
  limitTraceParams,
} from "@/lib/synthesis/traces/v2/history-limit";
import {
  buildVolumeModel,
  clipVolumeModel,
  needsHourlyVolume,
} from "@/lib/synthesis/traces/v2/volume";
import { resolveTraceRange } from "@/lib/synthesis/traces/view";
import {
  getLogsAggregate,
  getSessionsAggregate,
  getSpansAggregate,
  type LogsAggregate,
  type SessionsAggregate,
  type SpansAggregate,
  type TabAggregateOptions,
} from "./tab-aggregates";
import {
  LOG_LEVELS,
  type LogLevel,
  logLevelOf,
  parseTracesWindow,
  SUMMARY_SCOPE_LIST,
  SUMMARY_SCOPE_PARAM,
  TRACES_WINDOW_PARAM,
  type TracesTab,
  type TracesTabSummary,
  type TracesWindow,
  tracesWindowRange,
} from "./timeframe";

/**
 * The summary inside each Traces tab (RC-331): the
 * timeframe in `?window=` and the numbers of that tab only. Sessions:
 * sessions, failed, typical duration and cost. Spans: spans, errors, p50/p95
 * and kinds. Logs: records, levels and errors. Each has a volume chart. Only
 * the summary reads the timeframe; the tab's list keeps its own. With
 * `?scope=list` (RTL-25: Spans and Logs), the summary reads the list's own
 * range instead, so the tab has one time control. Each read is
 * supplementary: on its 5 s timeout, or any failure, the summary says the
 * numbers are unavailable and the tab still works.
 */

export interface TabSummaryDeps extends ResilientReadDeps {
  now: () => Date;
  sessions: (projectId: string, options: TabAggregateOptions) => Promise<SessionsAggregate>;
  spans: (projectId: string, options: TabAggregateOptions) => Promise<SpansAggregate>;
  logs: (projectId: string, options: TabAggregateOptions) => Promise<LogsAggregate>;
}

const OPERATION: Readonly<Record<TracesTab, string>> = {
  sessions: "traces_summary_sessions",
  spans: "traces_summary_spans",
  logs: "traces_summary_logs",
};
const logger = getLogger("traces-sessions/summary");
const defaultDeps: TabSummaryDeps = {
  now: () => new Date(),
  sessions: (projectId, options) =>
    supplementary("sessions", (db) => getSessionsAggregate(projectId, options, db)),
  spans: (projectId, options) =>
    supplementary("spans", (db) => getSpansAggregate(projectId, options, db)),
  logs: (projectId, options) => getLogsAggregate(projectId, options),
  logError: (message, error, fields) => logger.error({ ...fields, err: error }, message),
  reportServerException,
};

/** The list's range, resolved as the list resolves it: whole UTC days, or exact instants. */
export interface SummaryListRange {
  since: Date;
  until: Date;
  /** The UTC days the range touches, for the volume buckets. */
  from: string;
  to: string;
}

/** A preset window that ends now, or the tab list's own range. */
export type SummaryTimeframe = TracesWindow | SummaryListRange;

/** The summary's timeframe from its request: `?window=`, or with `?scope=list` the list's `range`, `from` and `to`. */
export function summaryTimeframeOf(
  query: URLSearchParams,
  now: Date,
  historyDays: HistoryDays = null,
): SummaryTimeframe {
  if (query.get(SUMMARY_SCOPE_PARAM) !== SUMMARY_SCOPE_LIST)
    return limitWindow(parseTracesWindow(query.getAll(TRACES_WINDOW_PARAM)), historyDays, now);
  const { params } = limitTraceParams(
    {
      range: query.get("range") ?? undefined,
      from: query.get("from") ?? undefined,
      to: query.get("to") ?? undefined,
    },
    historyDays,
    now,
  );
  const range = resolveTraceRange(params, now);
  return { since: range.since, until: range.until, from: range.from, to: range.to };
}

/** One tab's summary for a timeframe, or the unavailable state when its read fails. */
export async function loadTabSummary(
  projectId: string,
  tab: TracesTab,
  timeframe: SummaryTimeframe,
  deps: TabSummaryDeps = defaultDeps,
): Promise<TracesTabSummary> {
  const window = typeof timeframe === "string" ? timeframe : null;
  const range =
    typeof timeframe === "string" ? tracesWindowRange(timeframe, deps.now()) : timeframe;
  const options: TabAggregateOptions = {
    since: range.since,
    until: range.until,
    volumeBucket: bucketOf(timeframe),
  };
  const volume = (points: SessionsAggregate["volume"]) =>
    clipVolumeModel(
      buildVolumeModel({ from: range.from, to: range.to, points }),
      range.since,
      range.until,
    );
  return loadOrFallback<TracesTabSummary>(
    {
      operation: OPERATION[tab],
      distinctId: `project:${projectId}`,
      fallback: { status: "unavailable", tab, window },
      load: async (): Promise<TracesTabSummary> => {
        if (tab === "sessions") {
          const aggregate = await deps.sessions(projectId, options);
          return {
            status: "ok",
            tab,
            window,
            sessions: aggregate.count,
            failed: aggregate.failed,
            typicalDurationMs: aggregate.count > 0 ? aggregate.p50DurationMs : null,
            costUsd: aggregate.costUsd,
            volume: volume(aggregate.volume),
          };
        }
        if (tab === "spans") {
          const aggregate = await deps.spans(projectId, options);
          return {
            status: "ok",
            tab,
            window,
            spans: aggregate.count,
            errors: aggregate.errorCount,
            p50DurationMs: aggregate.count > 0 ? aggregate.p50DurationMs : null,
            p95DurationMs: aggregate.count > 0 ? aggregate.p95DurationMs : null,
            kinds: aggregate.kinds.map((row) => ({
              kind: formatSpanKind(row.kind),
              count: row.count,
            })),
            volume: volume(aggregate.volume),
          };
        }
        const aggregate = await deps.logs(projectId, options);
        const levels = levelsOf(aggregate.severities);
        return {
          status: "ok",
          tab,
          window,
          logs: aggregate.count,
          errors: levels
            .filter((row) => row.level === "error" || row.level === "fatal")
            .reduce((total, row) => total + row.count, 0),
          levels,
          volume: volume(aggregate.volume),
        };
      },
    },
    deps,
  );
}

/** Hourly bars for a short timeframe, daily for a long one. */
/** A preset window as it is, or its part in the history as a range. */
function limitWindow(window: TracesWindow, historyDays: HistoryDays, now: Date): SummaryTimeframe {
  const range = tracesWindowRange(window, now);
  const { since, until, limited } = limitTimeWindow(range, historyDays, now);
  return limited ? { since, until, from: since.toISOString().slice(0, 10), to: range.to } : window;
}

function bucketOf(timeframe: SummaryTimeframe): TabAggregateOptions["volumeBucket"] {
  if (typeof timeframe === "string") return timeframe === "30d" ? "day" : "hour";
  const days =
    (Date.parse(`${timeframe.to}T00:00:00.000Z`) - Date.parse(`${timeframe.from}T00:00:00.000Z`)) /
      86_400_000 +
    1;
  return needsHourlyVolume(days) ? "hour" : "day";
}

function supplementary<T>(tab: TracesTab, read: (db: BoundReadDb) => Promise<T>): Promise<T> {
  return withStatementTimeout(read, {
    operation: OPERATION[tab],
    timeoutMs: supplementaryReadTimeoutMs(),
    // The Sessions summary joins the turns, traces and summaries of every session of the window.
    nestedLoops: tab !== "sessions",
  });
}

/** Severity numbers folded into OTel levels, in level order; levels with no records are left out. */
function levelsOf(severities: LogsAggregate["severities"]): { level: LogLevel; count: number }[] {
  const counts = new Map<LogLevel, number>();
  for (const row of severities)
    counts.set(
      logLevelOf(row.severityNumber),
      (counts.get(logLevelOf(row.severityNumber)) ?? 0) + row.count,
    );
  return LOG_LEVELS.flatMap((level) =>
    counts.get(level) ? [{ level, count: counts.get(level) ?? 0 }] : [],
  );
}
