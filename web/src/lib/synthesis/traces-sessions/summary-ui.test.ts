// The runner only picks up `.ts`, so views are built with createElement.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ExploreLink } from "@/components/console/explore/ExploreLink";
import { LogsView } from "@/components/console/traces/LogsView";
import { RunsView } from "@/components/console/traces/RunsView";
import { SpansView } from "@/components/console/traces/SpansView";
import { TracesTimePicker } from "@/components/console/traces/TracesTimePicker";
import { MINI_VOLUME_HEIGHT } from "@/components/console/traces-sessions/MiniVolume";
import { SessionListView } from "@/components/console/traces-sessions/SessionListView";
import {
  type TabSummaryState,
  TabSummaryView,
} from "@/components/console/traces-sessions/TabSummary";
import { EMPTY_TRACE_AGGREGATE, EMPTY_TRACE_FACETS } from "@/lib/synthesis/traces/queries";
import { runStats } from "@/lib/synthesis/traces/v2/runs";
import { buildVolumeModel } from "@/lib/synthesis/traces/v2/volume";
import type { TracesWindow } from "./timeframe";

/** RC-312, RC-331: the summary inside each Traces tab, rendered as the app renders it. */

const PROJECT = "6b64f504-f84f-447a-afe4-fb84054735fb";
const NOW = "2026-11-08T10:30:00.000Z";
const TIME_WINDOW = {
  preset: "7d" as const,
  from: "2026-11-02",
  to: "2026-11-08",
  today: "2026-11-08",
  since: "2026-11-02T00:00:00.000Z",
  until: "2026-11-09T00:00:00.000Z",
};
/** The tab's picker, as each tab draws it in the summary's time slot. */
const PICKER = createElement(TracesTimePicker, {
  timeWindow: TIME_WINDOW,
  onSearchChange: () => {},
});
const VOLUME = buildVolumeModel({
  from: "2026-11-08",
  to: "2026-11-08",
  points: [
    { day: "2026-11-08", hour: 9, count: 40, errorCount: 3 },
    { day: "2026-11-08", hour: 10, count: 12, errorCount: 0 },
  ],
});

function inRouter(path: string, search: string, children: ReactNode): ReactElement {
  const router = {
    push: () => {},
    replace: () => {},
    refresh: () => {},
    back: () => {},
    forward: () => {},
    prefetch: () => {},
  };
  return createElement(
    AppRouterContext.Provider,
    { value: router as never },
    createElement(
      PathnameContext.Provider,
      { value: path },
      createElement(SearchParamsContext.Provider, { value: new URLSearchParams(search) }, children),
    ),
  );
}

function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function summary(state: TabSummaryState): string {
  return renderToStaticMarkup(createElement(TabSummaryView, { state, timeControl: PICKER }));
}

function ok(tab: "sessions" | "spans" | "logs", window: TracesWindow = "7d"): TabSummaryState {
  if (tab === "sessions")
    return {
      status: "ok",
      tab,
      window,
      sessions: 1_204,
      failed: 7,
      typicalDurationMs: 6_200,
      costUsd: 12.5,
      volume: VOLUME,
    };
  if (tab === "spans") {
    return {
      status: "ok",
      tab,
      window,
      spans: 9_870,
      errors: 12,
      p50DurationMs: 120,
      p95DurationMs: 2_400,
      kinds: [
        { kind: "Internal", count: 7_000 },
        { kind: "Client", count: 2_800 },
        { kind: "Server", count: 60 },
        { kind: "Producer", count: 10 },
      ],
      volume: VOLUME,
    };
  }
  return {
    status: "ok",
    tab,
    window,
    logs: 60,
    errors: 4,
    levels: [
      { level: "info", count: 45 },
      { level: "warn", count: 11 },
      { level: "error", count: 4 },
    ],
    volume: VOLUME,
  };
}

const EXPLORE = createElement(ExploreLink, { href: `/project/${PROJECT}/explore` });

const VIEWS = {
  sessions: () =>
    createElement(SessionListView, {
      projectId: PROJECT,
      timeWindow: TIME_WINDOW,
      actions: EXPLORE,
      filter: "all",
      rows: [],
      nextCursor: null,
      now: NOW,
      empty: null,
    }),
  turns: () =>
    createElement(RunsView, {
      projectId: PROJECT,
      actions: EXPLORE,
      now: NOW,
      timeWindow: TIME_WINDOW,
      rows: [],
      stats: runStats({ ...EMPTY_TRACE_AGGREGATE, count: 52 }),
      volume: VOLUME,
      facets: EMPTY_TRACE_FACETS,
      sort: { id: "started", direction: "desc" },
      nextCursor: null,
      paged: false,
      empty: null,
      latestRunAt: null,
      widerPreset: null,
      experiment: null,
    }),
  spans: () =>
    createElement(SpansView, {
      projectId: PROJECT,
      actions: EXPLORE,
      now: NOW,
      timeWindow: TIME_WINDOW,
      facets: EMPTY_TRACE_FACETS,
      groupBy: null,
      spans: [],
      operations: [],
      sort: { id: "started", direction: "desc" },
      nextCursor: null,
      paged: false,
      empty: null,
      latestAt: null,
      widerPreset: null,
    }),
  logs: () =>
    createElement(LogsView, {
      projectId: PROJECT,
      actions: EXPLORE,
      now: NOW,
      timeWindow: TIME_WINDOW,
      logs: [],
      experiments: [],
      nextCursor: null,
      paged: false,
      filtered: false,
    }),
};

function tab(name: keyof typeof VIEWS): string {
  const path = `/project/${PROJECT}/traces${name === "sessions" ? "" : `/${name}`}`;
  return renderToStaticMarkup(inRouter(path, "?range=7d", VIEWS[name]()));
}

test("each tab's summary has the tab's picker on top and only that tab's numbers (RTL-25)", () => {
  for (const name of ["sessions", "spans", "logs"] as const) {
    const html = summary(ok(name));
    assert.match(html, new RegExp(`data-tab-summary="${name}" data-summary-scope="list"`));
    assert.match(html, /data-summary-time[^>]*>.*aria-label="Time window: Last 7 days"/);
    assert.doesNotMatch(html, /aria-label="Timeframe"/, "no second time control");
  }
  assert.match(
    text(summary(ok("sessions"))),
    /Sessions 1,204 Failed 7 Typical duration 6(\.\d)? s Cost \$12\.50/,
  );
  const spans = text(summary(ok("spans")));
  assert.match(
    spans,
    /Spans 9,870 Errors 12 p50 120 ms p95 2(\.\d)? s By kind Internal 7,000 Client 2,800 Server 60 \+1 more/,
  );
  assert.doesNotMatch(spans, /Sessions|Cost|Typical/);
  const logs = text(summary(ok("logs")));
  assert.match(logs, /Logs 60 Errors 4 By level info 45 warn 11 error 4/);
  assert.doesNotMatch(logs, /Spans|Sessions|p95/);
});

test("the volume chart is tall, in the data color, with start and end labels and a readout", () => {
  for (const name of ["sessions", "spans", "logs"] as const) {
    const html = summary(ok(name));
    assert.match(html, /data-mini-volume/);
    assert.match(html, new RegExp(`<svg[^>]*height="${MINI_VOLUME_HEIGHT}"`));
    assert.ok(MINI_VOLUME_HEIGHT >= 48 && MINI_VOLUME_HEIGHT <= 64);
    assert.match(html, /fill="var\(--ds-chart-1\)"/, "bars in the data color");
    assert.match(html, /fill="var\(--ds-danger\)"/, "errors in red");
    assert.match(
      html,
      /data-volume-axis[^>]*><span>Nov 8 00:00<\/span><span>Nov 8 23:00<\/span>/,
      "start and end labels",
    );
    assert.match(
      text(html),
      new RegExp(`${name.charAt(0).toUpperCase()}${name.slice(1)} over time max 40`),
      "the readout, before a bar is hovered",
    );
    assert.match(
      html,
      /aria-label="52 [a-z]+, 3 (failed|errors), from Nov 8 00:00 to Nov 8 23:00"/,
    );
  }
});

test("an empty timeframe's chart says there is nothing, with no scale", () => {
  const empty = buildVolumeModel({ from: "2026-11-08", to: "2026-11-08", points: [] });
  const html = text(
    summary({
      status: "ok",
      tab: "logs",
      window: "24h",
      logs: 0,
      errors: 0,
      levels: [],
      volume: empty,
    }),
  );
  assert.match(
    html,
    /Logs 0 Errors 0 By level – No logs in this timeframe Nov 8 00:00 Nov 8 23:00/,
  );
  assert.doesNotMatch(html, /max/);
});

test("while reading, and when the aggregate was too slow, the summary says so and is not an error page", () => {
  assert.match(
    text(summary({ status: "loading", tab: "spans", window: null })),
    /Reading this window/,
  );
  const slow = summary({ status: "unavailable", tab: "logs", window: null });
  assert.match(slow, /data-summary-state="unavailable"/);
  assert.match(
    text(slow),
    /The numbers for this window are not available right now\. The list below still works\./,
  );
  assert.match(slow, /aria-label="Time window: Last 7 days"/, "the window can still change");
});

test("each tab has its own summary under the tabs, and nothing above the tabs, with no flag (RC-591)", () => {
  for (const name of ["sessions", "spans", "logs"] as const)
    assert.match(
      tab(name),
      new RegExp(`data-tab-summary="${name}" data-summary-scope="list"`),
      `${name}: the summary reads the tab's one window (RTL-25)`,
    );
  for (const name of ["sessions", "spans", "logs"] as const) {
    const html = tab(name);
    assert.equal(html.match(/data-tab-summary="/g)?.length, 1, `${name}: one summary`);
    const tabs = html.indexOf('aria-label="Traces sections"');
    assert.ok(tabs >= 0, `${name}: the tabs are drawn`);
    assert.ok(
      html.indexOf("data-tab-summary") > tabs,
      `${name}: the summary sits inside the tab, under the tabs`,
    );
  }
});

test("every Traces tab puts each control in the same place (RTL-25)", () => {
  for (const name of ["sessions", "turns", "spans", "logs"] as const) {
    const html = tab(name);
    const at = (marker: string) => {
      const index = html.indexOf(marker);
      assert.ok(index >= 0, `${name}: has ${marker}`);
      return index;
    };
    const order = [
      "<h1",
      ">Explore<",
      'aria-label="Traces sections"',
      'data-traces-slot="summary"',
      "data-summary-time",
      'data-summary-state="',
      "data-summary-chart",
      'data-traces-slot="filters"',
      'data-traces-slot="table"',
    ].map(at);
    assert.deepEqual(
      order,
      [...order].sort((left, right) => left - right),
      `${name}: title, Explore, tabs, then time and numbers left of the chart, then filters over the table`,
    );
    const header = html.slice(0, at('data-traces-slot="summary"'));
    assert.doesNotMatch(
      header,
      /Time window:|aria-label="Timeframe"/,
      `${name}: no time control in the header`,
    );
    const time = html.slice(at("data-summary-time"), at('data-summary-state="'));
    assert.match(
      time,
      /aria-label="Time window: Last 7 days"/,
      `${name}: one time control, on top of the numbers`,
    );
    assert.equal(
      html.match(/aria-label="Timeframe"|aria-label="Time window:/g)?.length,
      1,
      `${name}: exactly one time control`,
    );
  }
});

test("the Traces header title uses the design's tracking, scoped to this page (RTL-25)", () => {
  for (const name of ["sessions", "turns", "spans", "logs"] as const) {
    const html = tab(name);
    const header = html.match(/<header class="([^"]*)"/)?.[1] ?? "";
    assert.match(header, /\[&amp;_h1\]:tracking-\[-0\.01em\]/, `${name}: the title at -0.01em`);
  }
});
