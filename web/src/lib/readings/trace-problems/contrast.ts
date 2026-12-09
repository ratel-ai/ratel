/**
 * The cause of an issue, from the traces alone: what the units that have the
 * issue (runs, sessions, calls) have in common, several times as often as the
 * units without it, in both halves of the window. Each candidate is tested on
 * the same rules; the accepted one, if any, is the cause, and every other
 * candidate is kept with why it was dropped, so the page can say what was
 * ruled out.
 *
 * Candidates: the number of tool calls; a tool is used; a tool is used in a
 * unit of that many calls; a tool is called k times or more; the segment
 * (harness or agent); the model; the release (`service.version`); the tool
 * called just before the step read; the input size; the time spent in tool
 * calls. A narrower candidate is
 * named only when it explains more than a broader one: a tool over the number
 * of calls, any other kind over both.
 *
 * `runDriver` (`detect-run.ts`) is this search with its own three kinds and
 * its own minimums, and returns what it always did. Pure.
 */

export interface ContrastUnit {
  /** Epoch ms: which half of the window the unit falls in. */
  at: number;
  /** The unit has the issue. */
  hit: boolean;
  /** Tool calls in the unit (up to the step read, where there is one). */
  calls: number;
  /** How many times the unit called each tool. */
  tools: ReadonlyMap<string, number>;
  segment?: string | null;
  model?: string | null;
  release?: string | null;
  /** The tool called just before the step read. */
  before?: string | null;
  /** Input size: tokens for a model call, bytes for a tool call. */
  input?: number | null;
  /** The time the unit spent in tool calls, in ms; null where its calls carry no time. */
  toolMs?: number | null;
  /** The time the unit spent outside tool calls (the model's turns and the agent's own work), in ms; null where not known. */
  modelMs?: number | null;
}

export const CAUSE_KINDS = [
  "calls",
  "tool",
  "tool_calls",
  "tool_count",
  "segment",
  "model",
  "release",
  "before",
  "input",
  "tool_time",
  "model_time",
] as const;
export type CauseKind = (typeof CAUSE_KINDS)[number];

/** The kinds `runDriver` has always searched, in its order. */
export const RUN_DRIVER_KINDS: readonly CauseKind[] = ["calls", "tool", "tool_calls"];

export interface Tally {
  hit: number;
  runs: number;
}

export interface CauseCandidate {
  kind: CauseKind;
  /** Set on `tool`, `tool_calls`, `tool_count` and `before`. */
  toolId: string | null;
  /** Set on `calls`, `tool_calls` and `tool_count`: this many or more. Set on `input`: this size or more. Set on `tool_time`: this many ms of tool time or more; on `model_time`, of time outside tool calls. */
  calls: number | null;
  /** Set on `segment`, `model` and `release`. */
  value: string | null;
}

export interface Cause extends CauseCandidate {
  with: Tally;
  without: Tally;
}

/** Why a candidate is not the cause. */
export type DropReason =
  /** Too few units with it, or with the issue among them. */
  | "too_few"
  /** Not several times as often as without it. */
  | "weak"
  /** Several times as often, on too few units to tell from chance. */
  | "chance"
  /** Too small a part of the units with the issue. */
  | "narrow"
  /** One half of the window does not say the same. */
  | "one_half"
  /** A release that did not start at the change. */
  | "other_day"
  /** It held, but another candidate explains more. */
  | "beaten";

export interface TestedCause extends Cause {
  /** The rate with it over the rate without it; null where nothing was counted. */
  lift: number | null;
  /** The share of units with the issue that have it. */
  coverage: number;
  /** Null on the accepted cause. */
  dropped: DropReason | null;
}

export interface ContrastResult {
  cause: Cause | null;
  /** Every candidate tested, in the order tested. */
  tested: TestedCause[];
}

export interface ContrastOptions {
  kinds?: readonly CauseKind[];
  /** Units with the candidate, at least. */
  minRuns?: number;
  /** Units with the candidate and the issue, at least. */
  minHits?: number;
  /** Units without the candidate, at least. */
  minOther?: number;
  /** The gap between the two rates, in standard errors, at least (a two-proportion z-test). */
  minZ?: number;
}

export const CAUSE_CALLS = [2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20] as const;
export const CAUSE_MIN_LIFT = 3;
export const CAUSE_HALF_LIFT = 2;
export const CAUSE_MIN_COVERAGE = 0.2;
export const CAUSE_MIN_RUNS = 20;
export const CAUSE_MIN_HITS = 10;
/**
 * Many candidates are tested on one window, so a gap must be far from chance:
 * three standard errors (one-sided, about 1 in 1,000 on one candidate).
 */
export const CAUSE_MIN_Z = 3;
/** Input sizes tested: the quartiles of the units with the issue. */
const INPUT_QUANTILES = [0.25, 0.5, 0.75] as const;
/**
 * Tool times tested: these points of the times of the units with the issue, in
 * whole seconds. The low ones are there because a limit is an edge: the units
 * over it nearly all have the issue, so the lowest time among them says most.
 */
const TIME_QUANTILES = [0.05, 0.1, 0.25, 0.5, 0.75] as const;
/** No tool time under this is tested. */
export const TOOL_TIME_MIN_MS = 1_000;

const rate = (tally: Tally): number => (tally.runs > 0 ? tally.hit / tally.runs : 0);

/** How many standard errors the rate with the candidate is above the rate without it. */
export function gapZ(yes: Tally, no: Tally): number {
  const pooled = (yes.hit + no.hit) / (yes.runs + no.runs);
  const spread = Math.sqrt(pooled * (1 - pooled) * (1 / yes.runs + 1 / no.runs));
  return spread > 0 ? (rate(yes) - rate(no)) / spread : 0;
}

type Scored = TestedCause & { score: number };

export function contrast(
  units: readonly ContrastUnit[],
  options: ContrastOptions = {},
): ContrastResult {
  const kinds = new Set(options.kinds ?? CAUSE_KINDS);
  const minRuns = options.minRuns ?? CAUSE_MIN_RUNS;
  const minHits = options.minHits ?? CAUSE_MIN_HITS;
  const minOther = options.minOther ?? CAUSE_MIN_RUNS;
  const minZ = options.minZ ?? CAUSE_MIN_Z;
  const tested: Scored[] = [];
  const hits = units.filter((unit) => unit.hit).length;
  if (hits === 0) return { cause: null, tested: [] };
  const middle = [...units].sort((a, b) => a.at - b.at)[Math.floor(units.length / 2)]?.at ?? 0;
  const halves = [
    units.filter((unit) => unit.at < middle),
    units.filter((unit) => unit.at >= middle),
  ];
  const split = (list: readonly ContrastUnit[], has: (unit: ContrastUnit) => boolean) => {
    const yes: Tally = { hit: 0, runs: 0 };
    const no: Tally = { hit: 0, runs: 0 };
    for (const unit of list) {
      const side = has(unit) ? yes : no;
      side.runs += 1;
      if (unit.hit) side.hit += 1;
    }
    return { yes, no };
  };
  const score = (
    has: (unit: ContrastUnit) => boolean,
    candidate: CauseCandidate,
  ): Scored | null => {
    const { yes, no } = split(units, has);
    const lift =
      no.runs === 0 ? null : rate(no) > 0 ? rate(yes) / rate(no) : Number.POSITIVE_INFINITY;
    const coverage = yes.hit / hits;
    const entry: Scored = {
      ...candidate,
      with: yes,
      without: no,
      lift,
      coverage,
      dropped: null,
      score: coverage * (rate(yes) - rate(no)),
    };
    tested.push(entry);
    if (yes.runs < minRuns || yes.hit < minHits || no.runs === 0 || no.runs < minOther) {
      entry.dropped = "too_few";
      return null;
    }
    if ((lift ?? 0) < CAUSE_MIN_LIFT) {
      entry.dropped = "weak";
      return null;
    }
    if (coverage < CAUSE_MIN_COVERAGE) {
      entry.dropped = "narrow";
      return null;
    }
    if (minZ > 0 && gapZ(yes, no) < minZ) {
      entry.dropped = "chance";
      return null;
    }
    // Each half of the window says the same, so one busy day is not the cause.
    for (const half of halves) {
      const part = split(half, has);
      if (part.yes.hit < 3 || rate(part.yes) < CAUSE_HALF_LIFT * rate(part.no)) {
        entry.dropped = "one_half";
        return null;
      }
    }
    return entry;
  };
  // The one that covers the most of these units by the widest gap between the two rates; the first on a tie.
  const better = (a: Scored | null, b: Scored | null): Scored | null =>
    !b || (a && a.score >= b.score) ? a : b;
  const of = (kind: CauseKind, fields: Partial<CauseCandidate> = {}): CauseCandidate => ({
    kind,
    toolId: null,
    calls: null,
    value: null,
    ...fields,
  });

  let byCalls: Scored | null = null;
  if (kinds.has("calls"))
    for (const k of CAUSE_CALLS)
      byCalls = better(
        byCalls,
        score((unit) => unit.calls >= k, of("calls", { calls: k })),
      );
  // Only tools the units with the issue called can be its cause.
  const tools = new Map<string, number>();
  for (const unit of units) {
    if (!unit.hit) continue;
    for (const toolId of unit.tools.keys()) tools.set(toolId, (tools.get(toolId) ?? 0) + 1);
  }
  let byTool: Scored | null = null;
  for (const [toolId, count] of tools) {
    if (count < minHits) continue;
    if (kinds.has("tool"))
      byTool = better(
        byTool,
        score((unit) => unit.tools.has(toolId), of("tool", { toolId })),
      );
    if (kinds.has("tool_calls"))
      for (const k of CAUSE_CALLS)
        byTool = better(
          byTool,
          score(
            (unit) => unit.tools.has(toolId) && unit.calls >= k,
            of("tool_calls", { toolId, calls: k }),
          ),
        );
  }
  // The kinds `runDriver` never searched: each must explain more than both of the above.
  let byOther: Scored | null = null;
  if (kinds.has("tool_count"))
    for (const toolId of tools.keys())
      for (const k of CAUSE_CALLS.filter((n) => n >= 2))
        byOther = better(
          byOther,
          score(
            (unit) => (unit.tools.get(toolId) ?? 0) >= k,
            of("tool_count", { toolId, calls: k }),
          ),
        );
  const valueKinds = [
    ["segment", (unit: ContrastUnit) => unit.segment ?? null],
    ["model", (unit: ContrastUnit) => unit.model ?? null],
    ["release", (unit: ContrastUnit) => unit.release ?? null],
  ] as const;
  for (const [kind, read] of valueKinds) {
    if (!kinds.has(kind)) continue;
    const values = new Set(units.flatMap((unit) => (unit.hit && read(unit) ? [read(unit)!] : [])));
    // One value across every unit compares nothing.
    if (new Set(units.map(read)).size < 2) continue;
    for (const value of [...values].sort())
      byOther = better(
        byOther,
        score((unit) => read(unit) === value, of(kind, { value })),
      );
  }
  if (kinds.has("before")) {
    const befores = new Set(
      units.flatMap((unit) => (unit.hit && unit.before ? [unit.before] : [])),
    );
    for (const toolId of [...befores].sort())
      byOther = better(
        byOther,
        score((unit) => unit.before === toolId, of("before", { toolId })),
      );
  }
  if (kinds.has("input")) {
    const sizes = units
      .flatMap((unit) => (unit.hit && typeof unit.input === "number" ? [unit.input] : []))
      .sort((a, b) => a - b);
    const cuts = new Set(
      INPUT_QUANTILES.map((q) => sizes[Math.floor(q * (sizes.length - 1))]).filter(
        (n): n is number => n !== undefined && n > 0,
      ),
    );
    for (const size of cuts)
      byOther = better(
        byOther,
        score((unit) => (unit.input ?? -1) >= size, of("input", { calls: size })),
      );
  }
  if (kinds.has("tool_time")) {
    const times = units
      .flatMap((unit) => (unit.hit && typeof unit.toolMs === "number" ? [unit.toolMs] : []))
      .sort((a, b) => a - b);
    const cuts = new Set(
      TIME_QUANTILES.map(
        (q) => Math.floor((times[Math.floor(q * (times.length - 1))] ?? 0) / 1_000) * 1_000,
      ).filter((ms) => ms >= TOOL_TIME_MIN_MS),
    );
    for (const ms of cuts)
      byOther = better(
        byOther,
        score((unit) => (unit.toolMs ?? -1) >= ms, of("tool_time", { calls: ms })),
      );
  }

  if (kinds.has("model_time")) {
    const times = units
      .flatMap((unit) => (unit.hit && typeof unit.modelMs === "number" ? [unit.modelMs] : []))
      .sort((a, b) => a - b);
    const cuts = new Set(
      TIME_QUANTILES.map(
        (q) => Math.floor((times[Math.floor(q * (times.length - 1))] ?? 0) / 1_000) * 1_000,
      ).filter((ms) => ms >= TOOL_TIME_MIN_MS),
    );
    for (const ms of cuts)
      byOther = better(
        byOther,
        score((unit) => (unit.modelMs ?? -1) >= ms, of("model_time", { calls: ms })),
      );
  }

  const first = byTool && (!byCalls || byTool.score > byCalls.score) ? byTool : byCalls;
  const best = byOther && (!first || byOther.score > first.score) ? byOther : first;
  for (const entry of tested)
    if (entry.dropped === null && entry !== best) entry.dropped = "beaten";
  const strip = ({ score: _score, ...entry }: Scored): TestedCause => entry;
  return {
    cause: best
      ? {
          kind: best.kind,
          toolId: best.toolId,
          calls: best.calls,
          value: best.value,
          with: best.with,
          without: best.without,
        }
      : null,
    tested: tested.map(strip),
  };
}

/** The most telling of the candidates not taken: one a kind and subject, the ones that came closest first. */
export function ruledOut(result: ContrastResult, max = 5): TestedCause[] {
  const seen = new Set<string>();
  return result.tested
    .filter((entry) => entry.dropped !== null && entry.with.hit > 0)
    .sort((a, b) => b.coverage - a.coverage || (b.lift ?? 0) - (a.lift ?? 0))
    .filter((entry) => {
      const key = `${entry.kind}|${entry.toolId ?? ""}|${entry.value ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, max);
}

/** Whether a unit has the candidate a cause names. */
export function causeHolds(unit: ContrastUnit, cause: CauseCandidate): boolean {
  switch (cause.kind) {
    case "calls":
      return unit.calls >= (cause.calls ?? 0);
    case "tool":
      return cause.toolId !== null && unit.tools.has(cause.toolId);
    case "tool_calls":
      return (
        cause.toolId !== null && unit.tools.has(cause.toolId) && unit.calls >= (cause.calls ?? 0)
      );
    case "tool_count":
      return cause.toolId !== null && (unit.tools.get(cause.toolId) ?? 0) >= (cause.calls ?? 0);
    case "segment":
      return (unit.segment ?? null) === cause.value;
    case "model":
      return (unit.model ?? null) === cause.value;
    case "release":
      return (unit.release ?? null) === cause.value;
    case "before":
      return (unit.before ?? null) === cause.toolId;
    case "input":
      return (unit.input ?? -1) >= (cause.calls ?? 0);
    case "tool_time":
      return (unit.toolMs ?? -1) >= (cause.calls ?? 0);
    case "model_time":
      return (unit.modelMs ?? -1) >= (cause.calls ?? 0);
  }
}
