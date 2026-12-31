"use client";

import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { CopyButton } from "@ratel/design-system/code";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { StatRow } from "@ratel/design-system/stat-row";
import { Callout } from "@ratel/design-system/states";
import { Tabs } from "@ratel/design-system/tabs";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useAgentHintOnOpen } from "@/components/console/agent/PageContext";
import { tracesCrumbs } from "@/lib/console/crumbs";
import {
  buildTraceContentView,
  preferSpanContent,
  type TraceContentView,
} from "@/lib/ingest/otlp/content-view";
import type { RawSpanView, TraceRawRouteResponse } from "@/lib/ingest/otlp-raw/trace-raw-route";
import type { ReadProfile } from "@/lib/readings/trace-signals/project-profile";
import type { MissingParent } from "@/lib/synthesis/traces/top-span";
import type { AgentSubtree } from "@/lib/synthesis/traces/v2/agent-rollup";
import { costLabel } from "@/lib/synthesis/traces/v2/cost-label";
import { formatDuration, formatInteger, formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type { RunEvent, RunMetrics } from "@/lib/synthesis/traces/v2/run-metrics";
import { TURN_NOUN as noun } from "@/lib/synthesis/traces/v2/run-noun";
import type { RunTotals } from "@/lib/synthesis/traces/v2/run-summary";
import { INCOMPLETE_HINT, RUN_STATUS_LABEL, type RunStatus } from "@/lib/synthesis/traces/v2/runs";
import {
  STEP_KIND_LABEL,
  type StepKind,
  stepKind,
  stringAttribute,
} from "@/lib/synthesis/traces/v2/span-kind";
import {
  crowdedFolds,
  nearestVisible,
  timelineShape,
  withAncestorsOpen,
} from "@/lib/synthesis/traces/v2/timeline";
import {
  createUrlWriter,
  type QueryUpdates,
  withQueryUpdates,
} from "@/lib/synthesis/traces/v2/url-writer";
import type { TraceSpanView } from "@/lib/synthesis/traces/view";
import type { TraceWaterfallView } from "@/lib/synthesis/traces/waterfall";
import { readsAsRuns } from "@/lib/views/project-profile/copy";
import type { TraceSession } from "@/lib/views/session-chat/trace-session";
import { buildRunTimeline } from "@/lib/views/traces/run-timeline";
import { KIND_ORDER } from "./kind";
import { MissingParentNotice } from "./MissingParentNotice";
import { RunTimeline } from "./RunTimeline";
import { SpanDetails, SpanInspector } from "./SpanInspector";
import { type RawState, SpanIOPanel } from "./SpanIOPanel";
import { TraceAgents } from "./TraceAgents";
import { TraceConversation } from "./TraceConversation";
import { type LifecycleRecord, TraceRanking } from "./TraceRanking";
import { TraceRunMetrics } from "./TraceRunMetrics";
import { TraceSessionBar } from "./TraceSessionBar";
import { TraceTimeline } from "./TraceTimeline";
import { traceDescription } from "./trace-description";
import { TRACE_TAB_LABELS } from "./trace-tabs";

export type TraceTab = "timeline" | "conversation" | "run" | "details" | "ranking";

export interface TraceViewProps {
  projectId: string;
  traceId: string;
  /** The ask when captured, else the root span in plain words. */
  title: string;
  service: string | null;
  startedAt: string;
  status: RunStatus;
  /** The parent span that was not received; absent when the run's top-level span arrived. */
  missingParent?: MissingParent;
  totals: RunTotals;
  waterfall: TraceWaterfallView;
  /** The run's agents with each subtree's totals (AOBS-5); empty without a sub-agent. */
  agents?: readonly AgentSubtree[];
  /** How the run ran (AOBS-7): time split, context, cache and run events; null with nothing to show. */
  runMetrics?: RunMetrics | null;
  truncated: boolean;
  /** The run's `events.payload` content, read on the server; the spans' own content wins when they carry any. */
  payloadContent?: TraceContentView | null;
  lifecycle: readonly LifecycleRecord[];
  /** The list this trace was opened from, filters and page included. */
  listHref: string;
  /** The list with this run picked for comparison. */
  compareHref: string;
  initialTab: TraceTab;
  initialSpanId: string | null;
  runtimeEventsRoot: string | null;
  /** Inside another page (the session replay's Trace view): no page frame, a heading row instead. */
  embedded?: boolean;
  /**
   * The page draws the header itself, outside its Suspense (the trace page): only the body here.
   * The header's actions read the raw spans this view fetches through `TraceRawProvider`.
   */
  bodyOnly?: boolean;
  /** The session this turn is part of, and its turns (RC-472). */
  session?: TraceSession | null;
  /** The scorers' results of this trace, under its numbers. */
  scores?: ReactNode;
  /** The commit that produced this trace, under its numbers. */
  commit?: ReactNode;
  /**
   * Read the run's raw spans from the app's raw route (views redesign). Off in
   * an MCP view, which cannot reach the app's routes: the span pane keeps the
   * stored spans, as when the read fails.
   */
  fetchRaw?: boolean;
  /**
   * What content the traces hold (ADR-0020): an agent host or a tool server reads as a
   * Run timeline instead of a Conversation, and the copy says where the ask
   * lives. Absent or null (unreadable): as a chat, as before.
   */
  profile?: ReadProfile | null;
}

/** More children than this, and a step starts folded. */
const CROWDED_STEP_CHILDREN = 20;

/**
 * Traces, one run in full (v2): "What happened in this run?" The numbers on
 * top; then the timeline, the conversation, every raw attribute, and the
 * ranking records when an experiment touched the run. The tab and the
 * selected step live in the URL (`?tab=&span=`), so a link lands on both.
 */
export function TraceView(props: TraceViewProps) {
  const { waterfall, totals } = props;
  const rows = waterfall.rows;
  const shape = useMemo(() => timelineShape(rows.map((row) => row.depth)), [rows]);
  const { payloadContent = null } = props;
  const content = useMemo(
    () => preferSpanContent(buildTraceContentView(rows.map((row) => row.span)), payloadContent),
    [rows, payloadContent],
  );
  const runMetrics = props.runMetrics ?? null;
  // A failed run: the tucked-away agent may offer to say why.
  useAgentHintOnOpen(
    props.status === "failed" ? "trace-failed" : null,
    props.status === "failed" ? { id: props.traceId, error: firstError(rows) } : undefined,
  );
  // Each step's events, for its markers on the time axis and its inspector.
  const eventsBySpan = useMemo(() => {
    const bySpan = new Map<string, RunEvent[]>();
    for (const event of runMetrics?.events ?? []) {
      const list = bySpan.get(event.spanId);
      if (list) list.push(event);
      else bySpan.set(event.spanId, [event]);
    }
    return bySpan;
  }, [runMetrics]);
  // ADR-0020: a trace without a model call reads as a Run timeline, not a conversation.
  const profile = props.profile ?? null;
  const asRuns = readsAsRuns(profile);
  const runTimeline = useMemo(
    () => (asRuns ? buildRunTimeline(rows.map((row) => row.span)) : null),
    [asRuns, rows],
  );
  const hasModelCalls = useMemo(() => rows.some((row) => stepKind(row.span) === "model"), [rows]);
  const [tab, setTab] = useState<TraceTab>(() => {
    const initial =
      props.lifecycle.length === 0 && props.initialTab === "ranking"
        ? "timeline"
        : props.initialTab;
    if (runTimeline && initial === "conversation") return "run";
    if (!runTimeline && initial === "run") return "timeline";
    return initial;
  });
  const [selected, setSelected] = useState(() => {
    const index = rows.findIndex((row) => row.span.spanId === props.initialSpanId);
    return index >= 0 ? index : 0;
  });
  // A step with dozens of children (a sub-agent's tool calls) starts folded,
  // so a long run's tree fits on screen; the linked step stays in view.
  const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(() =>
    crowdedFolds(shape, CROWDED_STEP_CHILDREN, selected),
  );
  // Folding away the selected step shows its fold as selected; unfolding brings it back.
  const shown = nearestVisible(shape, collapsed, selected);
  const selectedRow = rows[shown] ?? rows[0];
  const traceStart = waterfall.startedAt ? Date.parse(waterfall.startedAt) : 0;

  // The tab and the step follow into the URL once the selection rests, never
  // on every key press: browsers cap history writes (lib/traces/v2/url-writer.ts).
  const pathname = usePathname();
  const writer = useMemo(
    () =>
      createUrlWriter((updates: QueryUpdates) => {
        // Only this page's own entry: never a page navigated to meanwhile.
        if (window.location.pathname !== pathname) return;
        window.history.replaceState(
          null,
          "",
          `${pathname}${withQueryUpdates(window.location.search, updates)}`,
        );
      }),
    [pathname],
  );
  useEffect(() => () => writer.cancel(), [writer]);

  const select = useCallback(
    (index: number) => {
      setSelected(index);
      // A step picked from elsewhere (an event, the inspector) unfolds into view.
      setCollapsed((current) => withAncestorsOpen(shape, current, index));
      const spanId = rows[index]?.span.spanId;
      if (spanId) writer.set({ span: spanId });
    },
    [rows, shape, writer],
  );

  const raw = useTraceRaw(props.projectId, props.traceId, props.fetchRaw !== false);
  // The page's header shows the download once the raw spans are in.
  const publishRaw = useContext(TraceRaw)?.publish;
  useEffect(() => publishRaw?.(raw), [publishRaw, raw]);
  // RC-501: a wrapper step shows its nearest model call's content, and links to it.
  const descendants = useMemo(() => {
    const out = [];
    for (
      let index = shown + 1;
      index < rows.length && rows[index]!.depth > rows[shown]!.depth;
      index += 1
    ) {
      const span = rows[index]!.span;
      out.push({
        spanId: span.spanId,
        spanClass: span.spanClass,
        attributes: { ...span.attributes, ...raw.spans.get(span.spanId)?.attributes },
      });
    }
    return out;
  }, [rows, shown, raw.spans]);
  const selectSpan = useCallback(
    (spanId: string) => {
      const index = rows.findIndex((row) => row.span.spanId === spanId);
      if (index >= 0) select(index);
    },
    [rows, select],
  );

  const toggle = useCallback((index: number) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, []);

  const changeTab = useCallback(
    (next: string) => {
      setTab(next as TraceTab);
      writer.set({ tab: next === "timeline" ? null : next });
    },
    [writer],
  );

  const kindSummary = useMemo(() => summarizeKinds(rows.map((row) => stepKind(row.span))), [rows]);

  const description = traceDescription(props.startedAt, props.service);
  const actions = (
    <TraceActions
      projectId={props.projectId}
      traceId={props.traceId}
      compareHref={props.compareHref}
      raw={raw}
    />
  );
  const body = (
    <>
      {props.truncated ? (
        <Callout tone="warning" title={`This ${noun.lower} is longer than 5,000 spans`}>
          The timeline shows its first 5,000 spans.
        </Callout>
      ) : null}
      {props.missingParent ? (
        <MissingParentNotice missing={props.missingParent} traceId={props.traceId} />
      ) : null}

      <StatRow
        stats={[
          {
            label: "Status",
            value: (
              <span className="inline-flex items-center gap-2">
                <span aria-hidden className={cn("size-2 rounded-full", STATUS_DOT[props.status])} />
                {RUN_STATUS_LABEL[props.status]}
              </span>
            ),
            hint:
              totals.failedSpans > 0
                ? `${formatInteger(totals.failedSpans)} of ${formatInteger(totals.spanCount)} spans failed`
                : props.status === "incomplete"
                  ? INCOMPLETE_HINT
                  : "Every span succeeded",
          },
          { label: "Duration", value: formatDuration(totals.durationMs) },
          {
            label: "Spans",
            value: formatInteger(totals.spanCount),
            hint: kindSummary || undefined,
          },
          {
            label: "Tokens",
            value: formatInteger(totals.tokens),
            hint:
              totals.tokens > 0
                ? `${formatInteger(totals.inputTokens)} in, ${formatInteger(totals.outputTokens)} out`
                : undefined,
          },
          { label: "Cost", value: costLabel(totals.costUsd, totals.unpricedCalls ?? 0) },
        ]}
      />

      {props.commit}
      {props.scores}

      <Tabs
        value={tab}
        onValueChange={changeTab}
        items={[
          {
            value: "timeline",
            label: TRACE_TAB_LABELS[0],
            content: (
              <div className="flex flex-col gap-6">
                {runMetrics ? <TraceRunMetrics metrics={runMetrics} onSelect={selectSpan} /> : null}
                {props.agents && props.agents.length > 0 ? (
                  <TraceAgents
                    agents={props.agents}
                    truncated={props.truncated}
                    selectedSpanId={selectedRow?.span.spanId ?? null}
                    onSelect={selectSpan}
                  />
                ) : null}
                <div
                  className={cn(
                    "grid items-start gap-4",
                    "xl:grid-cols-[minmax(0,1fr)_28rem] 2xl:grid-cols-[minmax(0,1fr)_34rem]",
                  )}
                >
                  <TraceTimeline
                    rows={rows}
                    durationMs={waterfall.durationMs}
                    shape={shape}
                    collapsed={collapsed}
                    selected={shown}
                    onSelect={select}
                    onToggle={toggle}
                    eventsBySpan={runMetrics ? eventsBySpan : undefined}
                  />
                  {selectedRow ? (
                    <SpanInspector
                      span={selectedRow.span}
                      offsetMs={Math.max(0, Date.parse(selectedRow.span.startedAt) - traceStart)}
                      runtimeEventsRoot={props.runtimeEventsRoot}
                      onShowDetails={() => changeTab("details")}
                      events={runMetrics ? eventsBySpan.get(selectedRow.span.spanId) : undefined}
                      showWait={runMetrics !== null}
                    >
                      <SpanIOPanel
                        key={selectedRow.span.spanId}
                        span={selectedRow.span}
                        raw={raw.spans.get(selectedRow.span.spanId) ?? null}
                        rawState={raw.state}
                        payload={payloadContent}
                        descendants={descendants}
                        turnHasContent={content.contentCaptured}
                        onSelectSpan={selectSpan}
                        profile={profile}
                        hasModelCalls={hasModelCalls}
                      />
                    </SpanInspector>
                  ) : null}
                </div>
              </div>
            ),
          },
          runTimeline
            ? {
                value: "run",
                label: "Run",
                content: (
                  <RunTimeline
                    timeline={runTimeline}
                    selectedSpanId={selectedRow?.span.spanId ?? null}
                    onSelect={(spanId) => {
                      selectSpan(spanId);
                      changeTab("timeline");
                    }}
                  />
                ),
              }
            : {
                value: "conversation",
                label: TRACE_TAB_LABELS[1],
                content: <TraceConversation content={content} profile={profile} />,
              },
          {
            value: "details",
            label: TRACE_TAB_LABELS[2],
            content: selectedRow ? (
              <div className="flex max-w-5xl flex-col gap-4">
                <p className="text-ui text-fg-muted">
                  {STEP_KIND_LABEL[stepKind(selectedRow.span)]}{" "}
                  <span className="font-mono text-xs text-fg">{selectedRow.span.name}</span>
                  <span className="text-fg-subtle">
                    . Pick another step in the timeline to see its attributes.
                  </span>
                </p>
                <SpanDetails span={selectedRow.span} traceId={props.traceId} />
              </div>
            ) : null,
          },
          ...(props.lifecycle.length > 0
            ? [
                {
                  value: "ranking",
                  label: "Ranking",
                  content: <TraceRanking records={props.lifecycle} />,
                },
              ]
            : []),
        ]}
      />
    </>
  );
  if (props.embedded) {
    return (
      <div className="flex flex-col gap-6" data-trace-embedded={props.traceId}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold text-fg">{props.title}</h2>
            <p className="text-ui text-fg-muted">{description}</p>
          </div>
          <div className="flex items-center gap-2">{actions}</div>
        </div>
        {body}
      </div>
    );
  }
  const pageBody = (
    <PageBody wide className="gap-6">
      {props.session ? (
        <TraceSessionBar projectId={props.projectId} session={props.session} />
      ) : null}
      {body}
    </PageBody>
  );
  if (props.bodyOnly) return pageBody;
  return (
    <Page>
      <PageHeader
        // The words are the shared crumb's; the link keeps the list's window and filters.
        crumbs={tracesCrumbs().map((crumb) => ({ ...crumb, href: props.listHref }))}
        title={props.title}
        description={description}
        actions={actions}
      />
      {pageBody}
    </Page>
  );
}

type RawResult = { state: RawState; spans: ReadonlyMap<string, RawSpanView> };

/** A trace's header actions: copy its id, download its raw spans once they are in, compare it. */
function TraceActions({
  projectId,
  traceId,
  compareHref,
  raw,
}: {
  projectId: string;
  traceId: string;
  compareHref: string;
  raw: RawResult | null;
}) {
  return (
    <>
      <CopyButton text={traceId} label="Copy trace ID" />
      {raw?.state === "ready" && raw.spans.size > 0 ? (
        <a
          href={`${rawUrl(projectId, traceId)}?format=otlp`}
          download
          className={buttonVariants({ variant: "secondary", size: "sm" })}
        >
          Download OTLP JSON
        </a>
      ) : null}
      <Link href={compareHref} className={buttonVariants({ variant: "secondary", size: "sm" })}>
        Compare
      </Link>
    </>
  );
}

const TraceRaw = createContext<{
  raw: RawResult | null;
  publish: (raw: RawResult) => void;
} | null>(null);

/**
 * Around a trace page's header and body: the body's view (`bodyOnly`) fetches the run's raw
 * spans, and the header's actions (`TracePageActions`) read them here.
 */
export function TraceRawProvider({ children }: { children: ReactNode }) {
  const [raw, publish] = useState<RawResult | null>(null);
  const value = useMemo(() => ({ raw, publish }), [raw]);
  return <TraceRaw value={value}>{children}</TraceRaw>;
}

/** A trace page's header actions, drawn by the page beside the body's `TraceView`. */
export function TracePageActions(props: {
  projectId: string;
  traceId: string;
  compareHref: string;
}) {
  return <TraceActions {...props} raw={useContext(TraceRaw)?.raw ?? null} />;
}

/**
 * The run's raw spans from `otlp_raw_exports`, fetched once. A failed read
 * leaves the pane on the stored spans; so does `enabled` false (an MCP view).
 */
function useTraceRaw(
  projectId: string,
  traceId: string,
  enabled: boolean,
): { state: RawState; spans: ReadonlyMap<string, RawSpanView> } {
  const [result, setResult] = useState<{
    state: RawState;
    spans: ReadonlyMap<string, RawSpanView>;
  }>(() => ({
    state: enabled ? "loading" : "ready",
    spans: new Map(),
  }));
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    fetch(rawUrl(projectId, traceId), { signal: controller.signal })
      .then(async (response) => {
        const body = (await response.json()) as TraceRawRouteResponse;
        if (!body.ok) throw new Error("trace raw read failed");
        setResult({
          state: "ready",
          spans: new Map(body.spans.map((span) => [span.spanId, span])),
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ state: "error", spans: new Map() });
      });
    return () => controller.abort();
  }, [projectId, traceId, enabled]);
  return result;
}

function rawUrl(projectId: string, traceId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/traces/${encodeURIComponent(traceId)}/raw`;
}

/** Status is a dot plus its word; an unfinished run is neither good nor bad. */
const STATUS_DOT: Readonly<Record<RunStatus, string>> = {
  completed: "bg-success",
  failed: "bg-danger",
  incomplete: "bg-fg-subtle",
};

/** "3 model calls, 2 tool calls": the run's shape in a line. */
function summarizeKinds(kinds: readonly StepKind[]): string {
  const counts = new Map<StepKind, number>();
  for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return KIND_ORDER.filter((kind) => kind !== "step" && kind !== "agent" && counts.get(kind))
    .map((kind) => {
      const count = counts.get(kind) ?? 0;
      const label = STEP_KIND_LABEL[kind].toLowerCase();
      return `${formatInteger(count)} ${count === 1 ? label : kind === "search" ? "searches" : `${label}s`}`;
    })
    .join(", ");
}

/**
 * What the first failed step says, as its inspector shows it: the error type, else the error's
 * message. Undefined when no step recorded one.
 */
function firstError(rows: readonly { span: TraceSpanView }[]): string | undefined {
  for (const { span } of rows) {
    if (span.statusCode !== 2) continue;
    const said =
      stringAttribute(span.attributes, "error.type") ??
      stringAttribute(span.attributes, "error.message") ??
      stringAttribute(span.attributes, "exception.message");
    if (said) return said;
  }
  return undefined;
}
