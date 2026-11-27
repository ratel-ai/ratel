import { evidenceOf, laneOf, round4 } from "@/lib/readings/trace-signals/signals/build";
import { DEFAULT_FLOORS, type Floors } from "@/lib/readings/trace-signals/signals/catalog";
import { waitsByName } from "@/lib/readings/trace-signals/signals/detect-health";
import type {
  CoverageStats,
  HostRun,
  HostStats,
  HostToolStats,
  RateStats,
} from "@/lib/readings/trace-signals/signals/host-accumulators";
import {
  quantile,
  wilson,
  wilsonHigh,
  wilsonLow,
} from "@/lib/readings/trace-signals/signals/severity";
import type {
  AnalysisContext,
  DetectedSignal,
  DetectionResult,
} from "@/lib/readings/trace-signals/signals/types";
import type { SignalKind } from "@/lib/readings/trace-signals/view";

/**
 * The run-level signals (RTL-410): the problems a tool provider really has,
 * read without a word of content. Found in Beluga MCP's data (an agent host:
 * Claude Code and Codex calling its tools) and kept general.
 *
 * - `release_failing` (subject: one release, `version:<v>`): runs of one
 *   `service.version` fail far more than the best release's. Fires at
 *   `minRuns` runs on both, a Wilson lower bound of at least `minLow`, a rate
 *   `minRatio` times the best's, and the two intervals apart.
 * - `caller_misuse` (subject: one tool for one caller, `caller:<agent>|<tool>`):
 *   the same tool fails far more for one calling agent than for the others
 *   (Codex misreading `plan_gate`'s input). Same rule over calls, with
 *   `minCalls` on both sides.
 * - `tool_mostly_failing` (subject: the tool): a tool fails on a large share of
 *   its calls (`minCalls`, a Wilson lower bound of `minLow`). Its precondition
 *   or its description is wrong.
 * - `gave_up_after_failure` (subject: the project): failed runs that nobody
 *   followed with a run that worked within `withinMs`, in the same
 *   conversation: the person gave up. Only failed runs at least `withinMs`
 *   before the window's end count. Fires at `minFailedRuns` and a Wilson lower
 *   bound of `minLow`.
 * - `stalled_calls` (subject: the tool): a normally quick tool (median at most
 *   `maxMedianMs`) whose calls sometimes hang: at least `minStalls` calls over
 *   max(`minStallMs`, `medianMultiple` times its median). Tools built to wait
 *   (a long-poll by name) are left out.
 * - `telemetry_gap` (subject: `gap:agent_name`, `gap:run_attrs`): some of the
 *   project's spans send `gen_ai.agent.name` or `ratel.run.*` and some do not,
 *   usually older releases. Fires at `minUnits` units and a missing share of
 *   at least `minShare`, only while some send it: never sent at all is a setup
 *   step, not a gap.
 *
 * Off unless `context.hostSignals` (the `projectProfiles` flag): then nothing
 * is measured and open signals of these kinds are kept.
 */

export const HOST_KINDS = [
  "release_failing",
  "caller_misuse",
  "tool_mostly_failing",
  "gave_up_after_failure",
  "stalled_calls",
  "telemetry_gap",
] as const satisfies readonly SignalKind[];

const NOTHING: DetectionResult = { signals: [], measured: new Set() };
/** Releases or error types named on a card at most. */
const NAMED = 5;

function topError(errors: ReadonlyMap<string, number>): { type: string | null; count: number } {
  let best: { type: string | null; count: number } = { type: null, count: 0 };
  for (const [type, count] of [...errors].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (count > best.count) best = { type, count };
  }
  return best;
}

function interval(k: number, n: number): { low: number; high: number } {
  const i = wilson(k, n);
  return { low: round4(i?.low ?? 0), high: round4(i?.high ?? 1) };
}

export function releaseFailing(stats: HostStats, floors: Floors): DetectedSignal[] {
  const f = floors.release_failing;
  const releases = [...stats.versions]
    .filter(([, v]) => v.n >= f.minRuns)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  if (releases.length < 2) return [];
  const [bestVersion, best] = releases.reduce((low, next) =>
    next[1].k / next[1].n < low[1].k / low[1].n ? next : low,
  );
  const bestShare = best.k / best.n;
  return releases.flatMap(([version, v]): DetectedSignal[] => {
    if (version === bestVersion) return [];
    const low = wilsonLow(v.k, v.n);
    const rate = v.k / v.n;
    if (low < f.minLow || rate < f.minRatio * bestShare || low <= wilsonHigh(best.k, best.n))
      return [];
    return [
      {
        kind: "release_failing",
        subjectKind: "project",
        subjectKey: `version:${version}`,
        subjectIds: [],
        entryKind: "tool",
        lane: laneOf(v.mix),
        severity: round4(low),
        impact: v.k,
        n: v.n,
        route: "show_turns",
        metrics: {
          k: v.k,
          n: v.n,
          version,
          share: round4(rate),
          bestVersion,
          bestK: best.k,
          bestN: best.n,
          bestShare: round4(bestShare),
          versions: releases.map(([name]) => name).slice(0, NAMED * 2),
          ...interval(v.k, v.n),
        },
        evidence: evidenceOf(v.failedEvidence.values(), v.k, v.mix),
      },
    ];
  });
}

export function callerMisuse(stats: HostStats, floors: Floors): DetectedSignal[] {
  const f = floors.caller_misuse;
  const tools = [...stats.callers].sort(([a], [b]) => (a < b ? -1 : 1));
  return tools.flatMap(([tool, byAgent]) => {
    if (byAgent.size < 2) return [];
    const all = [...byAgent.values()].reduce((sum, s) => ({ n: sum.n + s.n, k: sum.k + s.k }), {
      n: 0,
      k: 0,
    });
    return [...byAgent]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .flatMap(([agent, pair]): DetectedSignal[] => {
        const othersN = all.n - pair.n;
        const othersK = all.k - pair.k;
        if (pair.n < f.minCalls || othersN < f.minCalls) return [];
        const low = wilsonLow(pair.k, pair.n);
        const rate = pair.k / pair.n;
        const othersShare = othersK / othersN;
        if (
          low < f.minLow ||
          rate < f.minRatio * othersShare ||
          low <= wilsonHigh(othersK, othersN)
        )
          return [];
        const error = topError(pair.errorTypes);
        return [
          {
            kind: "caller_misuse",
            subjectKind: "project",
            subjectKey: `caller:${agent}|${tool}`,
            subjectIds: [tool],
            entryKind: "tool",
            lane: laneOf(pair.mix),
            severity: round4(low),
            impact: pair.k,
            n: pair.n,
            route: "rewrite_description",
            metrics: {
              k: pair.k,
              n: pair.n,
              agent,
              tool,
              share: round4(rate),
              othersK,
              othersN,
              othersShare: round4(othersShare),
              turns: pair.turns,
              errorType: error.type,
              errorShare: pair.k > 0 ? round4(error.count / pair.k) : 0,
              ...interval(pair.k, pair.n),
            },
            evidence: evidenceOf(pair.failedEvidence.values(), pair.k, pair.mix),
          },
        ];
      });
  });
}

export function toolMostlyFailing(stats: HostStats, floors: Floors): DetectedSignal[] {
  const f = floors.tool_mostly_failing;
  return [...stats.tools.values()]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .flatMap((tool): DetectedSignal[] => {
      if (tool.n < f.minCalls) return [];
      const low = wilsonLow(tool.k, tool.n);
      if (low < f.minLow) return [];
      const error = topError(tool.errorTypes);
      return [
        {
          kind: "tool_mostly_failing",
          subjectKind: "tool",
          subjectKey: tool.id,
          subjectIds: [tool.id],
          entryKind: "tool",
          lane: laneOf(tool.mix),
          severity: round4(low),
          impact: tool.k,
          n: tool.n,
          route: "rewrite_description",
          metrics: {
            k: tool.k,
            n: tool.n,
            tool: tool.id,
            share: round4(tool.k / tool.n),
            turns: tool.turns,
            errorType: error.type,
            errorShare: tool.k > 0 ? round4(error.count / tool.k) : 0,
            ...interval(tool.k, tool.n),
          },
          evidence: evidenceOf(tool.failedEvidence.values(), tool.k, tool.mix),
        },
      ];
    });
}

/** Each failed run, and whether a run that worked followed it in time in its conversation. */
export function gaveUpRuns(
  runs: readonly HostRun[],
  windowEnd: number,
  withinMs: number,
): { failed: number; gaveUp: HostRun[]; lastInConversation: number; recovered: number } {
  const bySession = new Map<string, HostRun[]>();
  for (const run of runs) {
    if (!run.sessionId) continue;
    const list = bySession.get(run.sessionId) ?? [];
    list.push(run);
    bySession.set(run.sessionId, list);
  }
  let failed = 0;
  let lastInConversation = 0;
  let recovered = 0;
  const gaveUp: HostRun[] = [];
  for (const list of bySession.values()) {
    list.sort((a, b) => a.startedAt - b.startedAt || (a.turnId < b.turnId ? -1 : 1));
    list.forEach((run, i) => {
      // Too close to the end of the window to know whether anyone tried again.
      if (!run.failed || run.endedAt + withinMs > windowEnd) return;
      failed += 1;
      const later = list.slice(i + 1);
      if (later.length === 0) lastInConversation += 1;
      const retried = later.some(
        (next) =>
          !next.failed &&
          next.startedAt >= run.startedAt &&
          next.startedAt <= run.endedAt + withinMs,
      );
      if (retried) recovered += 1;
      else gaveUp.push(run);
    });
  }
  return { failed, gaveUp, lastInConversation, recovered };
}

export function gaveUpAfterFailure(
  stats: HostStats,
  context: Pick<AnalysisContext, "windowEnd">,
  floors: Floors,
): DetectedSignal[] {
  const f = floors.gave_up_after_failure;
  const read = gaveUpRuns(stats.conversation, context.windowEnd.getTime(), f.withinMs);
  const k = read.gaveUp.length;
  const n = read.failed;
  if (n < f.minFailedRuns) return [];
  const low = wilsonLow(k, n);
  if (low < f.minLow) return [];
  return [
    {
      kind: "gave_up_after_failure",
      subjectKind: "project",
      subjectKey: "project",
      subjectIds: [],
      entryKind: "tool",
      lane: laneOf(stats.mix),
      severity: round4(low),
      impact: k,
      n,
      route: "show_turns",
      metrics: {
        k,
        n,
        share: round4(k / n),
        lastInConversation: read.lastInConversation,
        recovered: read.recovered,
        withinMs: f.withinMs,
        truncated: stats.conversationTruncated,
        ...interval(k, n),
      },
      evidence: evidenceOf(
        read.gaveUp.map((run) => run.sample),
        k,
      ),
    },
  ];
}

function stalled(tool: HostToolStats, floors: Floors): DetectedSignal[] {
  const f = floors.stalled_calls;
  const sample = tool.durations.values();
  if (tool.durations.total < f.minCalls || waitsByName(tool.id)) return [];
  const medianMs = quantile(sample, 0.5);
  if (medianMs === null || medianMs > f.maxMedianMs) return [];
  const barMs = Math.max(f.minStallMs, f.medianMultiple * medianMs);
  const stalls = tool.slow.filter((call) => call.tookMs >= barMs);
  // Candidates past the kept cap are counted at the kept share.
  const k =
    tool.slow.length > 0 ? Math.round((stalls.length / tool.slow.length) * tool.slowTotal) : 0;
  if (k < f.minStalls) return [];
  const n = tool.durations.total;
  const stalledMs = stalls.reduce((sum, call) => sum + call.tookMs, 0);
  return [
    {
      kind: "stalled_calls",
      subjectKind: "tool",
      subjectKey: tool.id,
      subjectIds: [tool.id],
      entryKind: "tool",
      lane: laneOf(tool.mix),
      severity: round4(wilsonLow(k, n)),
      impact: k,
      n,
      route: "none",
      metrics: {
        k,
        n,
        tool: tool.id,
        share: round4(k / n),
        medianMs: Math.round(medianMs),
        barMs: Math.round(barMs),
        p99Ms: Math.round(quantile(sample, 0.99) ?? 0),
        maxMs: Math.round(Math.max(...stalls.map((call) => call.tookMs))),
        stalledMs: Math.round(stalledMs),
      },
      evidence: evidenceOf(stalls, k),
    },
  ];
}

export function stalledCalls(stats: HostStats, floors: Floors): DetectedSignal[] {
  return [...stats.tools.values()]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .flatMap((tool) => stalled(tool, floors));
}

/** Releases missing the attribute on most of their units, worst first. */
function versionsWithout(stats: CoverageStats): string[] {
  return [...stats.versions]
    .filter(([version, v]) => version !== "" && v.missing / v.n >= 0.5)
    .sort(([a, x], [b, y]) => y.missing - x.missing || (a < b ? -1 : 1))
    .slice(0, NAMED)
    .map(([version]) => version);
}

function gap(
  key: "agent_name" | "run_attrs",
  stats: CoverageStats,
  floors: Floors,
): DetectedSignal[] {
  const f = floors.telemetry_gap;
  if (stats.n < f.minUnits || stats.missing === 0 || stats.missing === stats.n) return [];
  const share = stats.missing / stats.n;
  if (share < f.minShare) return [];
  return [
    {
      kind: "telemetry_gap",
      subjectKind: "project",
      subjectKey: `gap:${key}`,
      subjectIds: [],
      entryKind: "tool",
      lane: laneOf(stats.mix),
      severity: round4(share),
      impact: stats.missing,
      n: stats.n,
      route: "none",
      metrics: {
        k: stats.missing,
        n: stats.n,
        gap: key,
        share: round4(share),
        versions: versionsWithout(stats),
      },
      evidence: evidenceOf(stats.evidence.values(), stats.evidence.total, stats.mix),
    },
  ];
}

export function telemetryGaps(stats: HostStats, floors: Floors): DetectedSignal[] {
  return [
    ...gap("agent_name", stats.agentName, floors),
    ...gap("run_attrs", stats.runAttrs, floors),
  ];
}

/** Whether a rate needs the releases of two or more versions: a kind measured only when it can compare. */
function comparable(map: ReadonlyMap<string, RateStats>): boolean {
  return map.size >= 2;
}

export function detectHost(
  stats: HostStats | null,
  context: Pick<AnalysisContext, "windowEnd" | "hostSignals">,
  floors: Floors = DEFAULT_FLOORS,
): DetectionResult {
  if (!stats || !context.hostSignals || stats.runs === 0) return NOTHING;
  const measured = new Set<SignalKind>(["tool_mostly_failing", "stalled_calls"]);
  if (comparable(stats.versions)) measured.add("release_failing");
  if ([...stats.callers.values()].some(comparable)) measured.add("caller_misuse");
  if (stats.conversation.some((run) => run.sessionId !== null))
    measured.add("gave_up_after_failure");
  if (stats.agentName.n > 0 || stats.runAttrs.n > 0) measured.add("telemetry_gap");
  return {
    signals: [
      ...(measured.has("release_failing") ? releaseFailing(stats, floors) : []),
      ...(measured.has("caller_misuse") ? callerMisuse(stats, floors) : []),
      ...toolMostlyFailing(stats, floors),
      ...(measured.has("gave_up_after_failure") ? gaveUpAfterFailure(stats, context, floors) : []),
      ...stalledCalls(stats, floors),
      ...(measured.has("telemetry_gap") ? telemetryGaps(stats, floors) : []),
    ],
    measured,
  };
}
