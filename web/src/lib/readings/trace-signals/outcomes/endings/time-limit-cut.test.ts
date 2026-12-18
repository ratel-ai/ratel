import assert from "node:assert/strict";
import { test } from "node:test";
import { detectTimeLimitCut, timeLimitCuts } from "@/lib/readings/trace-problems/detect-run";
import type {
  ModelCall,
  RunSummary,
  SessionTimeline,
  ToolCall,
} from "@/lib/readings/trace-problems/types";
import { timeLimitCut } from "@/lib/readings/trace-signals/outcomes/endings/time-limit-cut";
import type {
  EndingContext,
  EndingTurn,
} from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { RunEndings } from "@/lib/readings/trace-signals/outcomes/run-queries";

/**
 * `time_limit_cut`: runs that stop at one length far over the usual run,
 * still working, read by the window rule Agent health uses (`timeLimitCuts`).
 */

const T0 = Date.UTC(2026, 8, 1, 9);
const LIMIT = 600_000;

/** One run of the window: its length, and what it did last. */
interface Seed {
  id: string;
  durationMs: number;
  /** How long before its end it last did something. */
  idleMs: number;
  /** Its last model call's output tokens: 0 is no answer. */
  outputTokens: number;
}

/** 50 usual runs of 20 s that answered, then the long ones given. */
function windowOf(long: Seed[]): Seed[] {
  const usual = Array.from({ length: 50 }, (_, i) => ({
    id: `usual-${i}`,
    durationMs: 20_000,
    idleMs: 0,
    outputTokens: 40,
  }));
  return [...usual, ...long];
}

const cutRuns = (n: number, prefix = "cut"): Seed[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `${prefix}-${i}`,
    durationMs: LIMIT,
    idleMs: 1_000,
    outputTokens: 0,
  }));

/** A run as the reading loads it (`loadRunEndings`). */
function endingsOf(seed: Seed, i: number): RunEndings {
  const at = T0 + i * 1_000_000;
  const last = at + seed.durationMs - seed.idleMs;
  return {
    failed: false,
    calls: [{ at: last, finishReason: null, outputTokens: seed.outputTokens, failed: false }],
    span: { at, durationMs: seed.durationMs, lastActiveAt: last },
  };
}

const contextOf = (seeds: Seed[]): EndingContext => ({
  projectId: "p-1",
  runs: new Map(seeds.map((seed, i) => [seed.id, endingsOf(seed, i)])),
  endingsRead: "tokens",
});

const turnsOf = (seeds: Seed[]): EndingTurn[] =>
  seeds.map((seed) => ({ turnId: `turn-${seed.id}`, sessionId: "s-1", runId: seed.id }));

test("runs that stop at one limit far over the usual run, still working, are cut", () => {
  const seeds = windowOf(cutRuns(12));
  const found = timeLimitCuts(
    seeds.map((seed, i) => {
      const run = endingsOf(seed, i);
      return {
        traceId: seed.id,
        at: run.span!.at,
        durationMs: seed.durationMs,
        failed: false,
        lastActiveAt: run.span!.lastActiveAt,
        unanswered: seed.outputTokens === 0,
      };
    }),
  );
  assert.equal(found?.ceiling, LIMIT);
  assert.deepEqual(
    found?.cut.map((run) => run.traceId),
    cutRuns(12).map((seed) => seed.id),
  );
});

test("turns of cut runs are time_limit_cut; the usual runs are not read", async () => {
  const seeds = windowOf(cutRuns(12));
  const read = await timeLimitCut.read(turnsOf(seeds), contextOf(seeds));
  assert.equal(read.size, 12);
  assert.equal(read.get("turn-cut-0"), "time_limit_cut");
  assert.equal(read.has("turn-usual-0"), false);
});

test("a window with too few runs for a baseline reads nothing", async () => {
  const seeds = [...windowOf([]).slice(0, 30), ...cutRuns(12)];
  assert.equal((await timeLimitCut.read(turnsOf(seeds), contextOf(seeds))).size, 0);
});

test("runs at the limit that sat idle, or answered, were not cut", async () => {
  const idle = cutRuns(12, "idle").map((seed) => ({ ...seed, idleMs: 300_000 }));
  const answered = cutRuns(12, "answered").map((seed) => ({ ...seed, outputTokens: 50 }));
  for (const long of [idle, answered]) {
    const seeds = windowOf(long);
    assert.equal((await timeLimitCut.read(turnsOf(seeds), contextOf(seeds))).size, 0);
  }
});

test("a run without its span is not read, and does not count toward the baseline", async () => {
  const seeds = windowOf(cutRuns(12));
  const context = contextOf(seeds);
  const runs = new Map(context.runs);
  for (const [id, run] of runs)
    if (id.startsWith("usual-")) runs.set(id, { ...run, span: undefined });
  assert.equal((await timeLimitCut.read(turnsOf(seeds), { ...context, runs })).size, 0);
});

test("Agent health's time_limit_cut finds the same runs on the same window", async () => {
  const seeds = windowOf(cutRuns(12));
  const summaries: RunSummary[] = seeds.map((seed, i) => ({
    traceId: seed.id,
    at: endingsOf(seed, i).span!.at,
    durationMs: seed.durationMs,
    failed: false,
  }));
  const timelines: SessionTimeline[] = seeds.map((seed, i) => {
    const run = endingsOf(seed, i);
    const call = {
      eventId: `e-${seed.id}`,
      toolId: "browse",
      at: run.span!.lastActiveAt! - 500,
      outcome: "ok",
      tookMs: 500,
      error: null,
      argsBytes: null,
      argsKey: null,
      argsExact: false,
      requestedToolId: null,
      segment: null,
      waitedMs: 500,
      traceId: seed.id,
    } satisfies ToolCall;
    const model: ModelCall = {
      at: run.span!.at,
      costUsd: null,
      tokens: seed.outputTokens,
      inputTokens: 0,
      outputTokens: seed.outputTokens,
      cachedTokens: 0,
      traceId: seed.id,
    };
    return { sessionId: `s-${seed.id}`, steps: [], calls: [call], modelCalls: [model] };
  });
  const health = detectTimeLimitCut(summaries, timelines).instances.map(
    (instance) => instance.sessionId,
  );
  const read = await timeLimitCut.read(turnsOf(seeds), contextOf(seeds));
  assert.deepEqual(
    health.sort(),
    [...read.keys()].map((turnId) => `s-${turnId.slice("turn-".length)}`).sort(),
  );
  assert.equal(health.length, 12);
});
