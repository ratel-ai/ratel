import type { NormalizedEvent } from "@/lib/ledger/types";

/**
 * One trace with a run is one turn in one session. A trace's rows can name different sessions: a
 * tool call is stored with what its own export says, and the root that names the session often ends,
 * and arrives, last. The segmenter groups by session before it groups by trace, so without this step
 * one trace would make two turns. Pure.
 *
 * Only a trace that holds a run (`agent_run`) changes. The tool calls of
 * any other trace keep the session each of them names.
 */

/** The key of an OTLP trace's turn. */
export function otlpTurnKey(traceId: string): string {
  return `otlp:${traceId}`;
}

/**
 * Every event of a run's trace in the session of the run. When a trace has more than one run (a run
 * that calls another one in a second process), the one that started first is the run, and the others
 * are part of it: their rows are left out. A tool call that is the root of such a trace joins the
 * run's turn too, not a session run of root tools.
 */
export function alignRunTraces(events: readonly NormalizedEvent[]): NormalizedEvent[] {
  const runs = new Map<string, NormalizedEvent>();
  for (const event of events) {
    if (event.role !== "run" || !event.traceId) continue;
    const known = runs.get(event.traceId);
    if (!known || startsBefore(event, known)) runs.set(event.traceId, event);
  }
  if (runs.size === 0) return [...events];
  return events.flatMap((event) => {
    const run = event.lane === "otlp" && event.traceId ? runs.get(event.traceId) : undefined;
    if (!run || event === run) return [event];
    if (event.role === "run") return [];
    const { rootTool: _, ...rest } = event;
    return [{ ...rest, sessionId: run.sessionId }];
  });
}

function startsBefore(a: NormalizedEvent, b: NormalizedEvent): boolean {
  return a.occurredAt < b.occurredAt || (a.occurredAt === b.occurredAt && a.id < b.id);
}

/** One stored call of the Ratel SDK, as much of it as {@link sdkRunTraces} reads. */
export interface SdkCall {
  sessionId: string | null;
  traceId: string | null;
  /** Epoch ms. */
  at: number;
}

/**
 * The traces, of these runs, whose calls the SDK reported too. An agent can send both: the SDK's
 * calls make the run's turn (`declared:` or `inferred:`), and the OTLP root of the same run would
 * make a second one. The SDK stamps the active trace id on its calls; a call without one (no active
 * span, or an older SDK) belongs to the run of its session that it falls inside.
 */
export function sdkRunTraces(
  runs: readonly NormalizedEvent[],
  calls: readonly SdkCall[],
): Set<string> {
  const traced = new Set(calls.flatMap((call) => call.traceId ?? []));
  const untraced = calls.filter((call) => call.traceId === null);
  const out = new Set<string>();
  for (const run of runs) {
    if (run.role !== "run" || !run.traceId) continue;
    const inside = (call: SdkCall) =>
      call.sessionId === run.sessionId && call.at >= run.occurredAt && call.at <= runEnd(run);
    if (traced.has(run.traceId) || untraced.some(inside)) out.add(run.traceId);
  }
  return out;
}

/** The events without the runs of these traces: the SDK's turn is the run's one turn. */
export function withoutSdkRuns(
  events: readonly NormalizedEvent[],
  sdkTraces: ReadonlySet<string>,
): NormalizedEvent[] {
  if (sdkTraces.size === 0) return [...events];
  return events.filter(
    (event) => event.role !== "run" || !event.traceId || !sdkTraces.has(event.traceId),
  );
}

/** When a run ended: its row carries the root span's start and its duration (RC-812). */
export function runEnd(run: Pick<NormalizedEvent, "occurredAt" | "tookMs">): number {
  return run.occurredAt + Math.max(0, run.tookMs ?? 0);
}
