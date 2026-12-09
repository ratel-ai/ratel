import type { RunSummary } from "@/lib/readings/trace-signals/signals/analyze";
import { type DetectedSignal, signalKey } from "@/lib/readings/trace-signals/signals/types";
import type { FigureBasis } from "@/lib/readings/trace-signals/view";
import type { SignalRecord } from "@/lib/views/health/signals/claims-model";
import type { CompletedRun } from "@/lib/views/health/signals/page-view";

/**
 * `healthFixedWindow` (RP-1800): the open issues told over the window the page shows, not over
 * the signal run's own window (30 to 90 days). The page model runs the detectors again over the
 * shown window and lays their figures onto the stored issues here.
 *
 * Only a stored open issue shows: it keeps its id (examples, hiding and fixes point at it) and its
 * status, and takes the window's severity, impact, n, metrics and evidence. A stored issue that
 * does not fire in the window is left out: the window has no evidence for it. An issue that fires
 * only in the window waits for the next signal run, which gives it an id.
 */

/** The stored open issues with the window's figures, worst first. */
export function fixedWindowRecords(
  stored: readonly SignalRecord[],
  detected: readonly DetectedSignal[],
): SignalRecord[] {
  const byKey = new Map(detected.map((signal) => [signalKey(signal), signal]));
  return stored
    .flatMap((record): SignalRecord[] => {
      const signal = byKey.get(signalKey(record));
      return signal ? [withFigures(record, signal)] : [];
    })
    .sort((a, b) => b.severity - a.severity || b.impact - a.impact);
}

/**
 * The run the page reads for a fixed window: the window's own reading, with what only the signal
 * job stores (setup, profile, self-corrections, the early-reading marks) from the stored run.
 */
export function fixedWindowRun(
  stored: CompletedRun,
  computed: {
    since: Date;
    until: Date;
    days: number;
    summary: RunSummary;
    turnsScanned: number;
    turnSourceMix: CompletedRun["turnSourceMix"];
    computedAt: Date;
  },
): CompletedRun {
  return {
    windowEnd: computed.until,
    windowDays: computed.days,
    finishedAt: computed.computedAt,
    summary: { ...stored.summary, ...computed.summary },
    ...(computed.turnSourceMix ? { turnSourceMix: computed.turnSourceMix } : {}),
    turnsScanned: computed.turnsScanned,
  };
}

/** The basis of a run's figures: its window, the turns it read and when. */
export function figureBasisOf(run: CompletedRun): FigureBasis {
  const until = run.windowEnd;
  const since = new Date(until.getTime() - run.windowDays * 86_400_000);
  return {
    window: { since: since.toISOString(), until: until.toISOString() },
    turnsScanned: run.turnsScanned ?? 0,
    computedAt: (run.finishedAt ?? until).toISOString(),
  };
}

function withFigures(record: SignalRecord, signal: DetectedSignal): SignalRecord {
  return {
    ...record,
    subjectIds: [...signal.subjectIds],
    entryKind: signal.entryKind,
    severity: signal.severity,
    impact: signal.impact,
    n: signal.n,
    // The stored extras (route, guards version, tool standing) stay; the window's figures win.
    metrics: { ...record.metrics, ...signal.metrics, route: signal.route },
    turnIds: [...signal.evidence.turnIds],
    traceEventIds: [...signal.evidence.traceEventIds],
    totalTurns: signal.evidence.totalTurns,
    turnSourceMix: signal.evidence.turnSourceMix,
  };
}
