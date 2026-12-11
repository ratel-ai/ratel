import {
  humanSpanName,
  type NamedSpan,
  type StepKind,
  stepKind,
  stepTitle,
} from "@/lib/ingest/otlp/step-kind";
import type {
  StoredRunStep,
  StoredRunSteps,
  StoredStepHop,
  StoredStepSequence,
} from "@/lib/readings/trace-signals/run-steps/types";
import { OTHER_STEP, RUN_STEPS_VERSION } from "@/lib/readings/trace-signals/run-steps/types";

/**
 * Run steps (ADR-0020), pure: a project's spans folded into runs of steps, with no project kind.
 *
 * - A run is one turn: one trace's spans. Its conversation (`session_id`) only links the turns:
 *   a conversation that lasts hours would otherwise be one run unlike any other (RAT-1919).
 * - A step is a span, named as the Traces view names it (`step-kind.ts`): a model call, a tool
 *   call, a search, an agent step, or any other span by its name. A span inside a model, tool or
 *   search call (an HTTP request, a retry of the client) is part of that step, not a step.
 * - A run's shape is its steps in order, with a step repeated back to back counted once.
 * - Per step: calls, failures (status error), retries (the same step right after it failed), the
 *   median time and the median own time (less the steps inside it: an agent's root encloses its
 *   calls). Per hop: how many runs went from one step to the next.
 *
 * Nothing is expected that the spans do not show, so nothing reads as missing.
 */

/** The span columns the fold reads; an `otel_spans` row has them all. */
export interface StepSpan extends NamedSpan {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  sessionId: string | null;
  startedAt: Date;
  durationMs: number;
  statusCode: number;
}

export interface FoldOptions {
  /** Distinct steps kept; the rarer ones read as one Other step. */
  maxStepKeys?: number;
  /** Shapes kept, commonest first. */
  maxShapes?: number;
  /** Steps of a shape kept; a longer run's shape ends with the first ones. */
  maxShapeSteps?: number;
  /** Hops kept, commonest first. */
  maxTransitions?: number;
  /** Timings kept per step for its median. */
  maxSamples?: number;
  /** Conversations counted per sequence at most. */
  maxConversations?: number;
}

const DEFAULTS: Required<FoldOptions> = {
  maxStepKeys: 60,
  maxShapes: 12,
  maxShapeSteps: 16,
  maxTransitions: 120,
  maxSamples: 400,
  maxConversations: 5_000,
};

/** A span's status code for an error (OTLP `STATUS_CODE_ERROR`). */
const STATUS_ERROR = 2;
/** Spans inside these steps belong to them. */
type FoldKind = Exclude<StepKind, "decision">;
const LEAF_KINDS: ReadonlySet<FoldKind> = new Set(["model", "tool", "search"]);

interface RunStep {
  key: string;
  failed: boolean;
  /** The top-level span of its trace. */
  root: boolean;
  ms: number;
  /** Its time less the steps inside it. */
  ownMs: number;
  /** When the step ended: the one that ends last says how the run ended. */
  endMs: number;
}

interface Run {
  steps: RunStep[];
  startMs: number;
  endMs: number;
  traceId: string;
  /** The conversation the turn belongs to, or null. */
  conversation: string | null;
}

interface StepTally {
  kind: FoldKind | "other";
  label: string;
  calls: number;
  failed: number;
  retries: number;
  roots: number;
  samples: number[];
  ownSamples: number[];
}

export function foldRunSteps(
  spans: readonly StepSpan[],
  options: FoldOptions = {},
): StoredRunSteps {
  const o = { ...DEFAULTS, ...options };
  const named = nameSteps(spans);
  const keep = commonestKeys(named, o.maxStepKeys);
  const runs = groupRuns(named, keep);

  const steps = new Map<string, StepTally>();
  const hops = new Map<string, StoredStepHop>();
  const shapes = new Map<string, ShapeTally>();
  for (const run of runs.values()) {
    tallySteps(run, steps, named.labels, o.maxSamples);
    const blocks = collapse(run.steps);
    for (let i = 1; i < blocks.length; i += 1) {
      const from = blocks[i - 1]!.key;
      const to = blocks[i]!.key;
      const id = `${from}\u0000${to}`;
      const hop = hops.get(id) ?? { from, to, n: 0 };
      hops.set(id, { ...hop, n: hop.n + 1 });
    }
    tallyShape(run, blocks, shapes, named.labels, o);
  }

  const conversations = new Set([...runs.values()].map(conversationOf));
  return {
    version: RUN_STEPS_VERSION,
    runs: runs.size,
    conversations: conversations.size,
    spansRead: spans.length,
    steps: [...steps.entries()]
      .map(([key, t]) => storedStep(key, t))
      .sort((a, b) => b.calls - a.calls || a.label.localeCompare(b.label)),
    transitions: [...hops.values()]
      .sort((a, b) => b.n - a.n || a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
      .slice(0, o.maxTransitions),
    shapes: [...shapes.values()]
      .sort((a, b) => b.runs - a.runs || a.signature.localeCompare(b.signature))
      .slice(0, o.maxShapes)
      .map(storedShape),
  };
}

/* ------------------------------ naming steps ------------------------------ */

interface NamedSteps {
  /** Each span that is a step, with its key and own time, in time order. */
  steps: { span: StepSpan; key: string; ownMs: number }[];
  labels: Map<string, { kind: FoldKind | "other"; label: string }>;
}

function nameSteps(spans: readonly StepSpan[]): NamedSteps {
  const ordered = [...spans].sort(
    (a, b) => a.startedAt.getTime() - b.startedAt.getTime() || a.spanId.localeCompare(b.spanId),
  );
  const kindOf = new Map<string, FoldKind>(
    ordered.map((s) => [`${s.traceId}/${s.spanId}`, foldKind(s)]),
  );
  const parentOf = new Map(ordered.map((s) => [`${s.traceId}/${s.spanId}`, s.parentSpanId]));
  const labels: NamedSteps["labels"] = new Map([[OTHER_STEP, { kind: "other", label: "Other" }]]);
  const stepSpans = ordered.filter((span) => !insideLeaf(span, kindOf, parentOf));
  // A step's own time leaves out the steps right inside it; inside a leaf nothing is a step, so a
  // model call keeps its HTTP request's time.
  const childMs = new Map<string, number>();
  for (const span of stepSpans) {
    if (!span.parentSpanId) continue;
    const parent = `${span.traceId}/${span.parentSpanId}`;
    childMs.set(parent, (childMs.get(parent) ?? 0) + Math.max(0, span.durationMs));
  }
  const steps: NamedSteps["steps"] = [];
  for (const span of stepSpans) {
    const id = `${span.traceId}/${span.spanId}`;
    const kind = kindOf.get(id) ?? "step";
    const label = kind === "step" ? humanSpanName(span.name) : stepTitle(span);
    const key = `${kind}:${label}`;
    if (!labels.has(key)) labels.set(key, { kind, label });
    const ownMs = Math.max(0, Math.max(0, span.durationMs) - (childMs.get(id) ?? 0));
    steps.push({ span, key, ownMs });
  }
  return { steps, labels };
}

/** A decision is a step by its name, as any span that is no call: this reading has no decisions. */
function foldKind(span: StepSpan): FoldKind {
  const kind = stepKind(span);
  return kind === "decision" ? "step" : kind;
}

/** Whether an ancestor in the same trace is a model, tool or search call. */
function insideLeaf(
  span: StepSpan,
  kindOf: ReadonlyMap<string, FoldKind>,
  parentOf: ReadonlyMap<string, string | null>,
): boolean {
  let parent = span.parentSpanId;
  for (let depth = 0; parent && depth < 64; depth += 1) {
    const id = `${span.traceId}/${parent}`;
    const kind = kindOf.get(id);
    if (kind && LEAF_KINDS.has(kind)) return true;
    parent = parentOf.get(id) ?? null;
  }
  return false;
}

/** The step keys kept: the commonest, at most `max`; the rest read as Other. */
function commonestKeys(named: NamedSteps, max: number): Set<string> {
  const counts = new Map<string, number>();
  for (const { key } of named.steps) counts.set(key, (counts.get(key) ?? 0) + 1);
  return new Set(
    [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, max)
      .map(([key]) => key),
  );
}

/* --------------------------------- runs ---------------------------------- */

function groupRuns(named: NamedSteps, keep: ReadonlySet<string>): Map<string, Run> {
  const runs = new Map<string, Run>();
  for (const { span, key, ownMs } of named.steps) {
    const start = span.startedAt.getTime();
    const end = start + Math.max(0, span.durationMs);
    const run = runs.get(span.traceId) ?? {
      steps: [],
      startMs: start,
      endMs: end,
      traceId: span.traceId,
      conversation: null,
    };
    run.conversation ??= span.sessionId;
    run.steps.push({
      key: keep.has(key) ? key : OTHER_STEP,
      failed: span.statusCode === STATUS_ERROR,
      root: !span.parentSpanId,
      ms: Math.max(0, span.durationMs),
      ownMs,
      endMs: end,
    });
    run.startMs = Math.min(run.startMs, start);
    run.endMs = Math.max(run.endMs, end);
    runs.set(span.traceId, run);
  }
  return runs;
}

/** The conversation a turn counts under: its own, or the turn itself when it has none. */
function conversationOf(run: Run): string {
  return run.conversation ? `conversation:${run.conversation}` : `trace:${run.traceId}`;
}

function tallySteps(
  run: Run,
  steps: Map<string, StepTally>,
  labels: NamedSteps["labels"],
  maxSamples: number,
): void {
  run.steps.forEach((step, i) => {
    const named = labels.get(step.key) ?? { kind: "other" as const, label: "Other" };
    const tally = steps.get(step.key) ?? {
      ...named,
      calls: 0,
      failed: 0,
      retries: 0,
      roots: 0,
      samples: [],
      ownSamples: [],
    };
    tally.calls += 1;
    if (step.failed) tally.failed += 1;
    if (step.root) tally.roots += 1;
    if (isRetry(run.steps, i)) tally.retries += 1;
    if (tally.samples.length < maxSamples) tally.samples.push(step.ms);
    if (tally.ownSamples.length < maxSamples) tally.ownSamples.push(step.ownMs);
    steps.set(step.key, tally);
  });
}

/**
 * The step that ended last: how the run ended. An agent's root span starts first and ends last,
 * so its failure is the run's, even when the last call inside it worked.
 */
function lastToEnd(steps: readonly RunStep[]): RunStep | undefined {
  return steps.reduce<RunStep | undefined>(
    (last, step) => (!last || step.endMs >= last.endMs ? step : last),
    undefined,
  );
}

/** The same step right after it failed. */
function isRetry(steps: readonly RunStep[], i: number): boolean {
  const before = steps[i - 1];
  return !!before && before.failed && before.key === steps[i]!.key;
}

interface Block {
  key: string;
  steps: RunStep[];
  first: number;
}

/** The run's steps with back-to-back repeats as one block. */
function collapse(steps: readonly RunStep[]): Block[] {
  const blocks: Block[] = [];
  steps.forEach((step, i) => {
    const last = blocks.at(-1);
    if (last && last.key === step.key) last.steps.push(step);
    else blocks.push({ key: step.key, steps: [step], first: i });
  });
  return blocks;
}

/* -------------------------------- shapes --------------------------------- */

interface ShapeTally {
  signature: string;
  runs: number;
  conversations: Set<string>;
  finished: number;
  runMs: number[];
  stepCounts: number[];
  steps: (StepTally & { key: string })[];
}

function tallyShape(
  run: Run,
  blocks: readonly Block[],
  shapes: Map<string, ShapeTally>,
  labels: NamedSteps["labels"],
  o: Required<FoldOptions>,
): void {
  const shown = blocks.slice(0, o.maxShapeSteps);
  const signature = shown.map((b) => b.key).join("\u0001");
  const shape = shapes.get(signature) ?? {
    signature,
    runs: 0,
    conversations: new Set<string>(),
    finished: 0,
    runMs: [],
    stepCounts: [],
    steps: shown.map((b) => ({
      key: b.key,
      ...(labels.get(b.key) ?? { kind: "other" as const, label: "Other" }),
      calls: 0,
      failed: 0,
      retries: 0,
      roots: 0,
      samples: [],
      ownSamples: [],
    })),
  };
  shape.runs += 1;
  if (shape.conversations.size < o.maxConversations) shape.conversations.add(conversationOf(run));
  if (!lastToEnd(run.steps)?.failed) shape.finished += 1;
  if (shape.runMs.length < o.maxSamples) shape.runMs.push(run.endMs - run.startMs);
  if (shape.stepCounts.length < o.maxSamples) shape.stepCounts.push(run.steps.length);
  shown.forEach((block, i) => {
    const tally = shape.steps[i]!;
    block.steps.forEach((step, j) => {
      tally.calls += 1;
      if (step.failed) tally.failed += 1;
      if (isRetry(run.steps, block.first + j)) tally.retries += 1;
      if (tally.samples.length < o.maxSamples) tally.samples.push(step.ms);
      if (tally.ownSamples.length < o.maxSamples) tally.ownSamples.push(step.ownMs);
    });
  });
  shapes.set(signature, shape);
}

/* -------------------------------- stored --------------------------------- */

function storedStep(key: string, t: StepTally): StoredRunStep {
  return {
    key,
    kind: t.kind,
    label: t.label,
    calls: t.calls,
    failed: t.failed,
    retries: t.retries,
    medianMs: median(t.samples),
    medianOwnMs: median(t.ownSamples),
    ...(t.roots > 0 ? { rootCalls: t.roots } : {}),
  };
}

function storedShape(s: ShapeTally): StoredStepSequence {
  return {
    runs: s.runs,
    conversations: s.conversations.size,
    finished: s.finished,
    medianMs: median(s.runMs),
    medianSteps: median(s.stepCounts),
    steps: s.steps.map((t) => storedStep(t.key, t)),
  };
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Math.round(value);
}
