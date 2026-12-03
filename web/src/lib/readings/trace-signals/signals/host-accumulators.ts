import { type EvidenceSample, emptyMix } from "@/lib/readings/trace-signals/signals/accumulators";
import {
  EVIDENCE_TURNS_STORED,
  LATENCY_RESERVOIR_SIZE,
} from "@/lib/readings/trace-signals/signals/catalog";
import { type OtelFacts, otelTraceIdOf } from "@/lib/readings/trace-signals/signals/otel-facts";
import { Reservoir } from "@/lib/readings/trace-signals/signals/severity";
import { isInvoke } from "@/lib/readings/trace-signals/signals/turn-facts";
import type { SignalTurn } from "@/lib/readings/trace-signals/signals/types";
import type { TurnSourceMix } from "@/lib/readings/trace-signals/view";

/**
 * Pass one of the run-level signals (RTL-410): what a tool provider needs to
 * know about the runs that call it, read without a word of content. Agent
 * hosts (Beluga MCP sees the calls Claude Code and Codex make to its tools)
 * and tool servers live here, but every OTLP-lane run counts, so a chat agent
 * gets the same readings.
 *
 * A run failed when its last call failed or its root span says so (an error
 * status, or `ratel.run.outcome`), the same rule as the Completed tile.
 *
 * Memory is bounded: by distinct tools, callers and releases, and by
 * {@link MAX_HOST_RUNS} compact runs for the conversation reading. Counters
 * are mutated in place while the stream runs and read once it ends.
 */

/** Compact runs kept for the "gave up after a failure" reading at most. */
export const MAX_HOST_RUNS = 50_000;
/** Slow-call candidates kept per tool at most. */
const MAX_STALL_CANDIDATES = 5_000;
/** A call this long or longer may be a stall; the detector raises the bar by the tool's median. */
export const STALL_CANDIDATE_MS = 10_000;

export interface RateStats {
  /** Units read (runs or calls), and those that failed. */
  n: number;
  k: number;
  /** Turns behind them. */
  turns: number;
  errorTypes: Map<string, number>;
  failedEvidence: Reservoir<EvidenceSample>;
  mix: TurnSourceMix;
}

export interface HostToolStats extends RateStats {
  id: string;
  durations: Reservoir<number>;
  /** Calls at or above {@link STALL_CANDIDATE_MS}, with their duration. */
  slow: (EvidenceSample & { tookMs: number })[];
  slowTotal: number;
}

/** One run, as the conversation reading needs it. */
export interface HostRun {
  turnId: string;
  /** The conversation it ran in; null when only the trace stood in for one. */
  sessionId: string | null;
  startedAt: number;
  endedAt: number;
  failed: boolean;
  sample: EvidenceSample;
}

export interface CoverageStats {
  /** Units read, and those missing the attribute. */
  n: number;
  missing: number;
  /** By release: units, and those missing it. */
  versions: Map<string, { n: number; missing: number }>;
  evidence: Reservoir<EvidenceSample>;
  mix: TurnSourceMix;
}

export interface HostStats {
  /** OTLP-lane runs read. */
  runs: number;
  mix: TurnSourceMix;
  /** Run failure by `service.version`. */
  versions: Map<string, RateStats>;
  /** Runs whose root sent a release. */
  versionedRuns: number;
  tools: Map<string, HostToolStats>;
  /** Tool calls by tool, then by the agent that made them. */
  callers: Map<string, Map<string, RateStats>>;
  conversation: HostRun[];
  conversationTruncated: boolean;
  /** Tool spans without `gen_ai.agent.name`. */
  agentName: CoverageStats;
  /** Agent runs whose root sent no `ratel.run.*`. */
  runAttrs: CoverageStats;
}

function rateStats(seed: string): RateStats {
  return {
    n: 0,
    k: 0,
    turns: 0,
    errorTypes: new Map(),
    failedEvidence: new Reservoir(EVIDENCE_TURNS_STORED, seed),
    mix: emptyMix(),
  };
}

function coverage(seed: string): CoverageStats {
  return {
    n: 0,
    missing: 0,
    versions: new Map(),
    evidence: new Reservoir(EVIDENCE_TURNS_STORED, seed),
    mix: emptyMix(),
  };
}

export function createHostStats(): HostStats {
  return {
    runs: 0,
    mix: emptyMix(),
    versions: new Map(),
    versionedRuns: 0,
    tools: new Map(),
    callers: new Map(),
    conversation: [],
    conversationTruncated: false,
    agentName: coverage("host:agent-name"),
    runAttrs: coverage("host:run-attrs"),
  };
}

/** The caller's name as people say it: `invoke_agent claude` is `claude`. */
export function callerName(agent: string): string {
  return agent.replace(/^invoke_agent\s+/i, "").trim() || agent;
}

function countMix(mix: TurnSourceMix, turn: Pick<SignalTurn, "turnSource">): void {
  mix[turn.turnSource] += 1;
}

function addCoverage(
  stats: CoverageStats,
  units: number,
  missing: number,
  version: string | null,
  sample: EvidenceSample,
  turn: SignalTurn,
): void {
  if (units <= 0) return;
  stats.n += units;
  stats.missing += missing;
  countMix(stats.mix, turn);
  const key = version ?? "";
  const byVersion = stats.versions.get(key) ?? { n: 0, missing: 0 };
  byVersion.n += units;
  byVersion.missing += missing;
  stats.versions.set(key, byVersion);
  if (missing > 0) stats.evidence.add(sample);
}

/** One run's contribution. Only OTLP-lane runs that called a tool count. */
export function accumulateHostTurn(stats: HostStats, turn: SignalTurn, facts: OtelFacts): void {
  if (turn.lane !== "otlp") return;
  const calls = turn.steps.filter(isInvoke);
  if (calls.length === 0) return;
  const traceId = otelTraceIdOf(turn);
  const root = traceId ? facts.roots?.get(traceId) : undefined;
  const lastFailed = calls.at(-1)?.outcome === "error";
  const failed = lastFailed || (root?.failed ?? false);
  const at = turn.endedAt.getTime();
  const sample = (eventId: string | null): EvidenceSample => ({
    turnId: turn.id,
    eventId,
    at,
    source: turn.turnSource,
  });
  const failedCall = calls.findLast((c) => c.outcome === "error");
  stats.runs += 1;
  countMix(stats.mix, turn);

  const version = root?.version ?? null;
  if (version) {
    stats.versionedRuns += 1;
    const v = stats.versions.get(version) ?? rateStats(`host:version:${version}`);
    v.n += 1;
    v.turns += 1;
    countMix(v.mix, turn);
    if (failed) {
      v.k += 1;
      v.failedEvidence.add(sample(failedCall?.traceEventId ?? null));
    }
    stats.versions.set(version, v);
  }

  const touched = new Set<string>();
  const touchedCallers = new Set<string>();
  for (const call of calls) {
    const fact = facts.stepFacts.get(call.traceEventId);
    const errorType = call.outcome === "error" ? (fact?.errorType ?? "error") : null;
    const tool = stats.tools.get(call.targetId) ?? {
      ...rateStats(`host:tool:${call.targetId}`),
      id: call.targetId,
      durations: new Reservoir<number>(LATENCY_RESERVOIR_SIZE, `host:latency:${call.targetId}`),
      slow: [],
      slowTotal: 0,
    };
    tool.n += 1;
    if (!touched.has(call.targetId)) {
      tool.turns += 1;
      countMix(tool.mix, turn);
      touched.add(call.targetId);
    }
    if (errorType) {
      tool.k += 1;
      tool.errorTypes.set(errorType, (tool.errorTypes.get(errorType) ?? 0) + 1);
      tool.failedEvidence.add(sample(call.traceEventId));
    }
    if (call.tookMs !== null && call.tookMs >= 0) {
      tool.durations.add(call.tookMs);
      if (call.tookMs >= STALL_CANDIDATE_MS) {
        tool.slowTotal += 1;
        if (tool.slow.length < MAX_STALL_CANDIDATES)
          tool.slow.push({ ...sample(call.traceEventId), tookMs: call.tookMs });
      }
    }
    stats.tools.set(call.targetId, tool);

    if (fact?.agent) {
      const agent = callerName(fact.agent);
      const byAgent = stats.callers.get(call.targetId) ?? new Map<string, RateStats>();
      const pair = byAgent.get(agent) ?? rateStats(`host:caller:${call.targetId}:${agent}`);
      pair.n += 1;
      const pairKey = `${call.targetId}\u0000${agent}`;
      if (!touchedCallers.has(pairKey)) {
        pair.turns += 1;
        countMix(pair.mix, turn);
        touchedCallers.add(pairKey);
      }
      if (errorType) {
        pair.k += 1;
        pair.errorTypes.set(errorType, (pair.errorTypes.get(errorType) ?? 0) + 1);
        pair.failedEvidence.add(sample(call.traceEventId));
      }
      byAgent.set(agent, pair);
      stats.callers.set(call.targetId, byAgent);
    }
  }

  // The conversation reading needs a real conversation: the trace id stand-in is none.
  const sessionId = traceId !== null && turn.sessionId === traceId ? null : turn.sessionId;
  if (stats.conversation.length < MAX_HOST_RUNS) {
    stats.conversation.push({
      turnId: turn.id,
      sessionId,
      startedAt: turn.startedAt.getTime(),
      endedAt: at,
      failed,
      sample: sample(failedCall?.traceEventId ?? null),
    });
  } else {
    stats.conversationTruncated = true;
  }

  const naming = traceId ? facts.toolNaming?.get(traceId) : undefined;
  if (naming)
    addCoverage(stats.agentName, naming.tools, naming.unnamed, version, sample(null), turn);
  if (root?.agentRun) {
    addCoverage(stats.runAttrs, 1, root.runAttrs ? 0 : 1, version, sample(null), turn);
  }
}
