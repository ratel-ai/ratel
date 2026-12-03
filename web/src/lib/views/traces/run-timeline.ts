import { rootFailed } from "@/lib/readings/trace-signals/signals/run-outcome";
import { formatDuration } from "@/lib/synthesis/traces/v2/format";
import { stepKind, stepTitle } from "@/lib/synthesis/traces/v2/span-kind";

/**
 * One run of an agent host or a tool server as a timeline (RTL-410): who
 * called (the caller agent), how the run ended, its release, and each call to
 * your tools on the run's own time axis, with the share of the run spent in
 * them. Beluga MCP's tools take a fraction of a percent of a Claude Code turn,
 * so the timeline says so instead of a conversation that never happened here.
 * Pure: spans in, the view model out. No content is read.
 */

/** The span fields the timeline reads; every trace span view satisfies it. */
export interface RunTimelineSpan {
  spanId: string;
  parentSpanId: string | null;
  name: string;
  spanClass: string;
  operationName?: string | null;
  statusCode: number;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  attributes: Readonly<Record<string, unknown>>;
}

export interface RunTimelineCall {
  spanId: string;
  tool: string;
  /** From the run's start. */
  offsetMs: number;
  durationMs: number;
  /** Of the run, in [0, 1], for the bar. */
  offsetRatio: number;
  durationRatio: number;
  failed: boolean;
  errorType: string | null;
}

export interface RunTimeline {
  /** The calling agent: `gen_ai.agent.name`, else the `invoke_agent` root's name. */
  caller: string | null;
  outcome: "ok" | "failed";
  /** What said so: the root's status, its `ratel.run.outcome`, or nothing (no failure reported). */
  outcomeSource: "status" | "outcome" | null;
  version: string | null;
  runMs: number;
  calls: RunTimelineCall[];
  failedCalls: number;
  /** Time inside your tools, overlaps counted once. */
  toolMs: number;
  /** Of the run, in [0, 1]; null when the run is a single tool call (a tool server's). */
  toolShare: number | null;
  /** When the first call came, from the run's start. */
  firstCallMs: number | null;
  /** One plain sentence. */
  summary: string;
}

const AGENT_PREFIX = /^invoke_agent\s+/i;

function text(attributes: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = attributes[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** Milliseconds covered by the intervals, overlaps counted once. */
export function toolTimeMs(intervals: readonly { start: number; end: number }[]): number {
  const sorted = [...intervals].filter((i) => i.end > i.start).sort((a, b) => a.start - b.start);
  let total = 0;
  let end = Number.NEGATIVE_INFINITY;
  let start = 0;
  for (const interval of sorted) {
    if (interval.start > end) {
      if (end > Number.NEGATIVE_INFINITY) total += end - start;
      start = interval.start;
      end = interval.end;
    } else {
      end = Math.max(end, interval.end);
    }
  }
  if (end > Number.NEGATIVE_INFINITY) total += end - start;
  return total;
}

/** A small share as people read it: one decimal under 10%, "<0.1%" for a sliver. */
export function shareLabel(share: number): string {
  if (share <= 0) return "0%";
  if (share < 0.001) return "<0.1%";
  if (share < 0.1) return `${(Math.round(share * 1000) / 10).toString()}%`;
  return `${Math.round(share * 100)}%`;
}

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

function rootOf(spans: readonly RunTimelineSpan[]): RunTimelineSpan | undefined {
  const ids = new Set(spans.map((s) => s.spanId));
  const roots = spans.filter((s) => s.parentSpanId === null || !ids.has(s.parentSpanId));
  return [...(roots.length > 0 ? roots : spans)].sort(
    (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt) || b.durationMs - a.durationMs,
  )[0];
}

function callerOf(root: RunTimelineSpan, tools: readonly RunTimelineSpan[]): string | null {
  const named = text(root.attributes, "gen_ai.agent.name");
  if (named) return named;
  if (root.operationName === "invoke_agent" || AGENT_PREFIX.test(root.name)) {
    const name = root.name.replace(AGENT_PREFIX, "").trim();
    if (name && name !== "invoke_agent") return name;
  }
  for (const tool of tools) {
    const agent = text(tool.attributes, "gen_ai.agent.name");
    if (agent) return agent;
  }
  return null;
}

function summaryOf(timeline: Omit<RunTimeline, "summary">): string {
  const [only] = timeline.calls;
  if (timeline.toolShare === null && only) {
    return `One call to ${only.tool}, ${formatDuration(only.durationMs)}.`;
  }
  if (timeline.calls.length === 0) return "This run called none of your tools.";
  const share = `Your tools took ${shareLabel(timeline.toolShare ?? 0)} of this ${formatDuration(timeline.runMs)} run.`;
  return timeline.firstCallMs !== null && timeline.firstCallMs >= 1_000
    ? `${share} The first call came ${formatDuration(timeline.firstCallMs)} in.`
    : share;
}

/** The run's timeline, or null without spans. */
export function buildRunTimeline(spans: readonly RunTimelineSpan[]): RunTimeline | null {
  const root = rootOf(spans);
  if (!root) return null;
  const start = Date.parse(root.startedAt);
  const ends = spans.map((s) => Date.parse(s.endedAt)).filter(Number.isFinite);
  const runMs = Math.max(root.durationMs, (ends.length > 0 ? Math.max(...ends) : start) - start, 0);
  const tools = spans
    .filter((s) => stepKind(s) === "tool")
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const ratio = (ms: number) => (runMs > 0 ? round4(Math.min(1, Math.max(0, ms / runMs))) : 0);
  const calls = tools.map((span): RunTimelineCall => {
    const offsetMs = Math.max(0, Date.parse(span.startedAt) - start);
    const failed = span.statusCode === 2;
    return {
      spanId: span.spanId,
      tool: stepTitle(span),
      offsetMs,
      durationMs: span.durationMs,
      offsetRatio: ratio(offsetMs),
      durationRatio: ratio(span.durationMs),
      failed,
      errorType: failed ? (text(span.attributes, "error.type") ?? "error") : null,
    };
  });
  const outcomeAttr = text(root.attributes, "ratel.run.outcome");
  const failed = rootFailed(root.statusCode, outcomeAttr);
  const outcomeSource: RunTimeline["outcomeSource"] =
    root.statusCode === 2 ? "status" : outcomeAttr ? "outcome" : null;
  const singleCall = tools.length === 1 && tools[0]!.spanId === root.spanId;
  const toolMs = toolTimeMs(
    calls.map((c) => ({ start: c.offsetMs, end: c.offsetMs + c.durationMs })),
  );
  const base: Omit<RunTimeline, "summary"> = {
    caller: callerOf(root, tools),
    outcome: failed ? "failed" : "ok",
    outcomeSource,
    version: text(root.attributes, "service.version"),
    runMs,
    calls,
    failedCalls: calls.filter((c) => c.failed).length,
    toolMs,
    toolShare: singleCall ? null : runMs > 0 ? round4(Math.min(1, toolMs / runMs)) : 0,
    firstCallMs: calls[0]?.offsetMs ?? null,
  };
  return { ...base, summary: summaryOf(base) };
}
