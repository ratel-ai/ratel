import {
  buildRunTimeline,
  type RunTimeline,
  type RunTimelineSpan,
} from "@/lib/views/traces/run-timeline";

/** What the preview reads: the newest trace, and its spans as the trace page reads them. */
export type TracePreviewDeps = {
  latestTraceId(projectId: string): Promise<string | null>;
  /** Null when the trace cannot be read. */
  spans(projectId: string, traceId: string): Promise<readonly RunTimelineSpan[] | null>;
};

const defaultDeps: TracePreviewDeps = {
  latestTraceId: async (projectId) => {
    const { listTraces } = await import("@/lib/synthesis/traces/queries");
    return (await listTraces(projectId, { limit: 1 })).items[0]?.traceId ?? null;
  },
  spans: async (projectId, traceId) => {
    const { loadTraceViewProps } = await import("@/lib/views/traces/trace-view-props");
    const props = await loadTraceViewProps(projectId, traceId, {
      listHref: "",
      compareHref: "",
      tab: undefined,
      spanId: null,
    });
    return props ? props.waterfall.rows.map((row) => row.span) : null;
  },
};

/**
 * The traces step, once a trace arrived, shows it in place: the newest trace's run (its caller,
 * outcome and tool calls on a time axis), the trace page's own model. Null with no trace yet, or
 * one that is not a run.
 */
export async function firstTracePreview(
  projectId: string,
  deps: TracePreviewDeps = defaultDeps,
): Promise<RunTimeline | null> {
  const traceId = await deps.latestTraceId(projectId);
  if (!traceId) return null;
  const spans = await deps.spans(projectId, traceId);
  return spans && spans.length > 0 ? buildRunTimeline(spans) : null;
}
