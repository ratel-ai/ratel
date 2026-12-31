import {
  buildRunTimeline,
  type RunTimeline,
  type RunTimelineSpan,
} from "@/lib/views/traces/run-timeline";
import { repeatedToolNote, type TraceCheckItem, traceCheck } from "./trace-check";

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
  return traceId ? tracePreview(projectId, traceId, deps) : null;
}

/** One trace's run, as the trace page draws it; null when it cannot be read or is not a run. */
export async function tracePreview(
  projectId: string,
  traceId: string,
  deps: Pick<TracePreviewDeps, "spans"> = defaultDeps,
): Promise<RunTimeline | null> {
  const spans = await deps.spans(projectId, traceId);
  return spans && spans.length > 0 ? buildRunTimeline(spans) : null;
}

/** The newest trace as the traces step shows it once it arrived: its run, and its check. */
export type FirstTraceRead = {
  /** Null for a trace that is not a run: it has no timeline to draw. */
  timeline: RunTimeline | null;
  check: TraceCheckItem[];
  /** The tool that ran more than one time with nothing to tell its calls apart (`repeatedToolNote`). */
  repeated: string | null;
  /** The console's own test trace (`test-trace.ts`): it proves the address and the key only. */
  test: boolean;
};

/** The attribute of the console's test span (`TEST_TRACE_ATTRIBUTE`). */
const TEST_TRACE_KEY = "ratel.test_trace";

/**
 * The newest trace's run and what it lets Ratel read (`traceCheck`), from one read of its spans.
 * Null with no trace yet, or one that cannot be read.
 */
export async function firstTraceRead(
  projectId: string,
  given: Partial<TracePreviewDeps> = {},
): Promise<FirstTraceRead | null> {
  const deps = { ...defaultDeps, ...given };
  const traceId = await deps.latestTraceId(projectId);
  if (!traceId) return null;
  const spans = await deps.spans(projectId, traceId);
  if (!spans || spans.length === 0) return null;
  return {
    timeline: buildRunTimeline(spans),
    check: traceCheck(spans),
    repeated: repeatedToolNote(spans),
    test: spans.some((span) => span.attributes[TEST_TRACE_KEY] === true),
  };
}
