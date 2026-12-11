import { outcomePillars, scoreBasisOf } from "@/lib/readings/trace-signals/health-outcomes";
import {
  type HealthScoreView,
  healthScoreView,
  parseStoredHealthScore,
  type StoredHealthScore,
  scoredIssues,
} from "@/lib/readings/trace-signals/health-score";
import type { ReadProfile } from "@/lib/readings/trace-signals/project-profile";
import { stepHighlights } from "@/lib/readings/trace-signals/run-steps/highlights";
import { parseStoredRunSteps } from "@/lib/readings/trace-signals/run-steps/types";
import type { TraceSignalRow } from "@/lib/readings/trace-signals/schema";
import {
  parseStoredSetup,
  setupFactsFor,
  setupWithoutToolCalls,
} from "@/lib/readings/trace-signals/setup-facts";
import type { RunSummary } from "@/lib/readings/trace-signals/signals/analyze";
import { flowView } from "@/lib/readings/trace-signals/signals/flow-model";
import {
  captureLevelOf,
  type DayBucket,
  emptyBucket,
  evidenceSpanDays,
  shapesFor,
  type TileWindow,
  tilesFor,
  totalOver,
  windowDays,
} from "@/lib/readings/trace-signals/signals/project-metrics";
import { signalKey } from "@/lib/readings/trace-signals/signals/types";
import { existingToolStanding } from "@/lib/readings/trace-signals/signals/unknown-tool-standing";
import { callsNoTool, dailyFor } from "@/lib/readings/trace-signals/toolless-run-health";
import type {
  CaptureLevel,
  CaptureUnlock,
  EvidenceTurn,
  HealthPageModel,
  HealthTile,
  NoToolCalls,
  SignalKind,
  SignalStatus,
  SignalSubjectKind,
  SignalTier,
  SignalView,
  SourceMode,
  TurnShapeView,
  TurnSourceMix,
  WindowDays,
} from "@/lib/readings/trace-signals/view";
import {
  FIRST_READING_FLOOR,
  type LowConfidence,
  SIGNAL_KINDS,
} from "@/lib/readings/trace-signals/view";
import type { WorkflowInsights } from "@/lib/readings/trace-signals/workflows/decide";
import type { WorkflowLabels } from "@/lib/readings/trace-signals/workflows/name";
import { claimModel, type SignalRecord } from "@/lib/views/health/signals/claims-model";
import { hasLinkedRuns, linkedTilesFor } from "@/lib/views/health/signals/linked-metrics";
import {
  otelCaptureLevel,
  otelCaptureUnlocks,
  otelShapesFor,
  otelTilesFor,
} from "@/lib/views/health/signals/otel-metrics";
import { mixOrFallback, sourceModeOf } from "@/lib/views/health/source-mode";
import { workflowsView } from "@/lib/views/health/workflows-view";

/**
 * Assembles the page's `HealthPageModel` from what the loader read: the latest
 * completed run (its summary holds the daily buckets and the flow), the open
 * signals, their evidence stories and the catalog's display names. Pure, so
 * the page's three states and the plan slicing are testable without a database.
 */

/** What content capture would add, shown as ghost rows by the capture nudge. */
export const CAPTURE_UNLOCKS: readonly CaptureUnlock[] = [
  {
    key: "cooccurring_intents",
    label: "Intents that travel together",
    description: "Asks that arrive in the same turn, drafted into one skill.",
  },
  {
    key: "detour_clusters",
    label: "Detour clusters",
    description: "The phrasings that send the agent on a second search.",
  },
  {
    key: "identical_repeats",
    label: "Identical repeat calls",
    description: "The same call with the same arguments, told apart from real follow-ups.",
  },
  {
    key: "classifier_junk",
    label: "Junk judged by a classifier",
    description: "Which listed hits could never have answered the ask.",
  },
];

const KINDS: ReadonlySet<string> = new Set(SIGNAL_KINDS);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

export function mixOf(value: unknown): TurnSourceMix {
  const m = asRecord(value);
  const n = (k: string) => (typeof m[k] === "number" ? (m[k] as number) : 0);
  return { declared: n("declared"), inferred: n("inferred"), otlp: n("otlp") };
}

/** A stored row as the claim builder reads it; null for a kind this build does not know. */
export function toSignalRecord(row: TraceSignalRow): SignalRecord | null {
  if (!KINDS.has(row.kind)) return null;
  const subject = asRecord(row.subject);
  const evidence = asRecord(row.evidence);
  return {
    id: row.id,
    kind: row.kind as SignalKind,
    status: row.status as SignalStatus,
    tier: row.tier as SignalTier,
    subjectKind: row.subjectKind as SignalSubjectKind,
    subjectKey: row.subjectKey,
    subjectIds: strings(subject.ids),
    entryKind: subject.entryKind === "skill" ? "skill" : "tool",
    severity: row.severity,
    impact: row.impact,
    n: row.n,
    metrics: asRecord(row.metrics),
    turnIds: strings(evidence.turnIds),
    traceEventIds: Array.isArray(evidence.traceEventIds)
      ? evidence.traceEventIds.map((v) => (typeof v === "string" ? v : null))
      : [],
    totalTurns: typeof evidence.totalTurns === "number" ? evidence.totalTurns : 0,
    turnSourceMix: mixOf(evidence.turnSourceMix),
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
  };
}

/** Parses a stored run summary; null when it is missing or from another version. */
export function parseRunSummary(value: unknown): RunSummary | null {
  const s = asRecord(value);
  if (s.version !== 1 || !Array.isArray(s.daily) || typeof s.coveredFrom !== "string") return null;
  const flow = asRecord(s.flow);
  if (!Array.isArray(flow.nodes) || !Array.isArray(flow.edges)) return null;
  return value as RunSummary;
}

export interface CompletedRun {
  windowEnd: Date;
  windowDays: number;
  finishedAt: Date | null;
  summary: RunSummary;
  /** The run's turn counts by source (`trace_signal_runs.turn_source_mix`); absent falls back to the buckets'. */
  turnSourceMix?: TurnSourceMix;
  /** Closed turns the run read: what an issue's reach is a share of. Absent, the page has no Health score. */
  turnsScanned?: number;
}

export interface PageInputs {
  windowDays: WindowDays;
  run: CompletedRun | null;
  /** Closed turns in the page window when there is no run yet. */
  liveTurns: number;
  signals: readonly SignalRecord[];
  evidence: ReadonlyMap<string, readonly EvidenceTurn[]>;
  names: ReadonlyMap<string, string>;
  /** Model-written workflow names by workflow id; absent, workflows are named by their tools. */
  labels?: WorkflowLabels;
  /** What the choice model read from captured asks; absent without it. */
  insights?: WorkflowInsights | null;
  /** Defaults to `FIRST_READING_FLOOR`. */
  floor?: number;
  /**
   * Set only with `cloud-tool-run-insights` on (RC-828): a reading from this
   * many closed turns up to `floor` shows, marked low confidence. Absent,
   * a reading under `floor` is the collecting page.
   */
  lowConfidenceFloor?: number;
  /** Earlier readings' stored Health scores, newest first (`listEarlierHealthScores`). */
  scoreHistory?: readonly unknown[];
  /** What content the traces hold (ADR-0020); absent when unreadable. */
  profile?: ReadProfile | null;
  /**
   * `healthFixedWindow` (RP-1800): `run` is the shown window's own reading, so the band reads its
   * days (a custom `since`/`until` too).
   */
  fixedWindow?: boolean;
  /** `healthFixedWindow` on: calls work counts failed calls only, as the span tools do. */
  healthFixedWindow?: boolean;
  /** `toollessRunHealth` on: the runs that call no tool count, and their steps show. */
  toollessRuns?: boolean;
  /** The signal run whose window the stored steps cover, when `run` is another window's reading. */
  stepsRun?: CompletedRun;
}

function toSignalView(
  record: SignalRecord,
  names: ReadonlyMap<string, string>,
  evidenceDays: number,
  evidence: readonly EvidenceTurn[],
  labels?: WorkflowLabels,
): SignalView {
  const claim = claimModel(record, names, evidenceDays, labels);
  const toolStanding = existingToolStanding(record.metrics);
  return {
    id: record.id,
    kind: record.kind,
    ...(toolStanding ? { toolStanding } : {}),
    tier: record.tier,
    status: record.status,
    subject: claim.subject,
    claim: claim.claim,
    claimSegments: claim.claimSegments,
    figure: claim.figure,
    severity: record.severity,
    impact: record.impact,
    cost: claim.cost,
    n: record.n,
    interval: claim.interval,
    fix: claim.fix,
    fixRoute: claim.fixRoute,
    caveat: claim.caveat,
    turnSourceMix: record.turnSourceMix,
    evidence: { chart: claim.chart, turns: [...evidence], totalTurns: record.totalTurns },
    firstSeenAt: record.firstSeenAt,
    lastSeenAt: record.lastSeenAt,
  };
}

/** Tiles with no figures: before a first reading. */
function pendingTiles(end: Date, sub: string): HealthTile[] {
  return tilesFor([], { end, days: 7, coveredFrom: "", floor: Infinity }).map((tile) => ({
    ...tile,
    sub,
  }));
}

/** What the band, the shapes and the nudge read, by where the turns come from. */
interface SourceReadings {
  tiles: HealthTile[];
  shapes: TurnShapeView[];
  captureLevel: CaptureLevel;
  captureUnlocks: readonly CaptureUnlock[];
}

/**
 * The SDK readings, or for a project that only sends OpenTelemetry the ones
 * OTel can measure: no search tiles, the OTel shapes, and the OTel options
 * still to turn on. `mixed` keeps the SDK page.
 */
export function sourceReadings(
  mode: SourceMode,
  daily: readonly DayBucket[],
  total: DayBucket,
  w: TileWindow,
  /** The reading holds no tool call at all: no figure of tool calls, and no shape. */
  noToolCalls = false,
): SourceReadings {
  if (mode === "otel") {
    return {
      tiles: otelTilesFor(daily, w, noToolCalls),
      shapes: noToolCalls ? [] : otelShapesFor(total),
      captureLevel: otelCaptureLevel(total),
      captureUnlocks: otelCaptureUnlocks(total),
    };
  }
  const captureLevel = captureLevelOf(total);
  return {
    // SDK runs linked to OpenTelemetry model calls swap in cost and model calls per run.
    tiles: hasLinkedRuns(total) ? linkedTilesFor(daily, w) : tilesFor(daily, w),
    shapes: shapesFor(total),
    captureLevel,
    captureUnlocks: captureLevel === "content" ? [] : CAPTURE_UNLOCKS,
  };
}

export function buildHealthPageModel(given: PageInputs, now: Date = new Date()): HealthPageModel {
  const inputs = withSwitchedDays(given);
  const floor = inputs.floor ?? FIRST_READING_FLOOR;
  if (!inputs.run) {
    return {
      windowDays: inputs.windowDays,
      turns: inputs.liveTurns,
      floor,
      captureLevel: "events",
      turnSourceMix: { declared: 0, inferred: 0, otlp: 0 },
      tiles: pendingTiles(
        now,
        inputs.liveTurns >= floor
          ? "First reading is being computed."
          : "Waiting for enough turns.",
      ),
      flow: { nodes: [], edges: [], totalTools: 0 },
      shapes: shapesFor(emptyBucket("")),
      signals: [],
      tooEarly: [],
      lockedCount: 0,
      evidenceTurnsPerSignal: 0,
      captureUnlocks: CAPTURE_UNLOCKS,
      computedAt: null,
      signalWindowDays: null,
      sourceMode: "sdk",
      workflows: null,
      setup: null,
    };
  }
  const { summary, windowEnd } = inputs.run;
  const shownDays = inputs.fixedWindow ? inputs.run.windowDays : inputs.windowDays;
  const total = totalOver(summary.daily, windowDays(windowEnd, shownDays));
  const lowConfidence = lowConfidenceOf(total.turns, floor, inputs.lowConfidenceFloor);
  const shownFloor = lowConfidence ? inputs.lowConfidenceFloor! : floor;
  const sourceMode = sourceModeOf(mixOrFallback(inputs.run.turnSourceMix, total.mix));
  const window = {
    end: windowEnd,
    days: shownDays,
    coveredFrom: summary.coveredFrom,
    floor: shownFloor,
  };
  const noToolCalls =
    sourceMode === "otel" && callsNoTool(summary.daily) ? noToolCallsOf(inputs) : null;
  const readings = sourceReadings(sourceMode, summary.daily, total, window, noToolCalls !== null);
  // The signals and the flow come from the run's window, not the selected one;
  // they claim only the days the project has actually sent turns in.
  const span =
    evidenceSpanDays(summary.daily, windowEnd, inputs.run.windowDays) || inputs.run.windowDays;
  const signals = inputs.signals.map((record) =>
    toSignalView(record, inputs.names, span, inputs.evidence.get(record.id) ?? [], inputs.labels),
  );
  const setup = setupFactsFor(
    parseStoredSetup((summary as RunSummary & { setup?: unknown }).setup),
    inputs.profile ?? null,
  );
  const open = inputs.signals.map((r) => ({ key: signalKey(r), id: r.id, kind: r.kind }));
  const flow = flowView(summary.flow, open, inputs.names);
  return {
    windowDays: inputs.windowDays,
    turns: total.turns,
    floor: shownFloor,
    captureLevel: readings.captureLevel,
    turnSourceMix: total.mix,
    sourceMode,
    tiles: readings.tiles,
    flow: noToolCalls ? { ...flow, nodes: [], edges: [] } : flow,
    shapes: readings.shapes,
    signals,
    tooEarly: [],
    lockedCount: 0,
    evidenceTurnsPerSignal: Math.max(0, ...signals.map((s) => s.evidence.turns.length)),
    captureUnlocks: readings.captureUnlocks,
    computedAt: inputs.run.finishedAt?.toISOString() ?? null,
    signalWindowDays: span,
    workflows: workflowsView({
      stored: summary.workflows,
      signals,
      names: inputs.names,
      labels: inputs.labels,
      insights: inputs.insights,
    }),
    // Written by every run since the setup card; older summaries read as null.
    // The facts asked for, from the step types the traces hold (ADR-0020); without a profile, as before.
    setup: noToolCalls ? setupWithoutToolCalls(setup) : setup,
    ...(inputs.profile ? { profile: inputs.profile } : {}),
    ...(typeof summary.unbuiltAtStart === "number" && summary.unbuiltAtStart > 0
      ? { unbuiltAtReading: summary.unbuiltAtStart }
      : {}),
    ...(summary.earlyReading === true ? { earlyReading: true as const } : {}),
    ...(summary.earlyReading === true && inputs.run.turnsScanned === 0 && total.turns > 0
      ? { emptyEarlyReading: true as const }
      : {}),
    score: scoreFor(inputs),
    ...(lowConfidence ? { lowConfidence } : {}),
    ...(noToolCalls ? { noToolCalls } : {}),
  };
}

/** The inputs with the days the `toollessRunHealth` switch lets the page read. */
function withSwitchedDays(inputs: PageInputs): PageInputs {
  if (!inputs.run) return inputs;
  const { summary } = inputs.run;
  const daily = dailyFor(summary.daily, inputs.toollessRuns === true);
  return { ...inputs, run: { ...inputs.run, summary: { ...summary, daily } } };
}

/** What stands in for the tool figures: the stored run steps (ADR-0020), over the window they cover. */
function noToolCallsOf(inputs: PageInputs): NoToolCalls | null {
  const run = inputs.stepsRun ?? inputs.run;
  if (!run) return null;
  const steps = parseStoredRunSteps(run.summary.runSteps);
  return {
    steps: steps ? stepHighlights(steps) : null,
    stepsWindowDays:
      evidenceSpanDays(run.summary.daily, run.windowEnd, run.windowDays) || run.windowDays,
  };
}

/** The low-confidence mark of a reading with `turns` closed turns; null outside [low floor, floor). */
function lowConfidenceOf(
  turns: number,
  floor: number,
  lowFloor: number | undefined,
): LowConfidence | null {
  if (lowFloor === undefined || turns < lowFloor || turns >= floor) return null;
  return { turns, firmsUpAt: floor };
}

/**
 * The reading's Health score (RC-225, v2 RC-226): its measured rates over the
 * reading's own window, and every open issue before the plan cuts the list
 * (a locked issue still costs points, it is only not named).
 */
function scoreFor(inputs: PageInputs): HealthScoreView | null {
  const run = inputs.run;
  const turnsRead = run?.turnsScanned;
  if (!run || turnsRead === undefined) return null;
  const history = (inputs.scoreHistory ?? [])
    .map(parseStoredHealthScore)
    .filter((s): s is StoredHealthScore => s !== null);
  const window = { end: run.windowEnd, days: run.windowDays };
  const pillars = outcomePillars(run.summary, window, {
    failedCallsOnly: inputs.healthFixedWindow === true,
  });
  return healthScoreView(
    scoredIssues(inputs.signals),
    turnsRead,
    history,
    pillars,
    scoreBasisOf(run.summary, window),
  );
}
