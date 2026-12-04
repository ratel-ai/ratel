import {
  humanSpanName,
  type NamedSpan,
  type StepKind,
  stepKind,
  stepTitle,
} from "@/lib/ingest/otlp/step-kind";
import type {
  StoredFlowShape,
  StoredFlowStep,
  StoredFlows,
  StoredFlowTransition,
} from "@/lib/readings/trace-signals/flows/types";
import { FLOWS_VERSION, OTHER_STEP } from "@/lib/readings/trace-signals/flows/types";

/**
 * Flows (RAT-1787), pure: a project's spans folded into runs of steps, with no project kind.
 *
 * - A run is a conversation's spans (`session_id`), or one trace's when it has none.
 * - A step is a span, named as the Traces view names it (`step-kind.ts`): a model call, a tool
 *   call, a search, an agent step, or any other span by its name. A span inside a model, tool or
 *   search call (an HTTP request, a retry of the client) is part of that step, not a step.
 * - A run's shape is its steps in order, with a step repeated back to back counted once.
 * - Per step: calls, failures (status error), retries (the same step right after it failed) and
 *   the median time. Per hop: how many runs went from one step to the next.
 *
 * Nothing is expected that the spans do not show, so nothing reads as missing.
 */

/** The span columns the fold reads; an `otel_spans` row has them all. */
export interface FlowSpan extends NamedSpan {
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
}

const DEFAULTS: Required<FoldOptions> = {
  maxStepKeys: 60,
  maxShapes: 12,
  maxShapeSteps: 16,
  maxTransitions: 120,
  maxSamples: 400,
};

/** A span's status code for an error (OTLP `STATUS_CODE_ERROR`). */
const STATUS_ERROR = 2;
/** Spans inside these steps belong to them. */
const LEAF_KINDS: ReadonlySet<StepKind> = new Set(["model", "tool", "search"]);

interface RunStep {
  key: string;
  failed: boolean;
  ms: number;
  /** When the step ended: the one that ends last says how the run ended. */
  endMs: number;
}

interface Run {
  steps: RunStep[];
  startMs: number;
  endMs: number;
}

interface StepTally {
  kind: StepKind | "other";
  label: string;
  calls: number;
  failed: number;
  retries: number;
  samples: number[];
}

export function foldFlows(spans: readonly FlowSpan[], options: FoldOptions = {}): StoredFlows {
  const o = { ...DEFAULTS, ...options };
  const named = nameSteps(spans);
  const keep = commonestKeys(named, o.maxStepKeys);
  const runs = groupRuns(named, keep);

  const steps = new Map<string, StepTally>();
  const hops = new Map<string, StoredFlowTransition>();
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

  return {
    version: FLOWS_VERSION,
    runs: runs.size,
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
  /** Each span that is a step, with its key, in time order. */
  steps: { span: FlowSpan; key: string }[];
  labels: Map<string, { kind: StepKind | "other"; label: string }>;
}

function nameSteps(spans: readonly FlowSpan[]): NamedSteps {
  const ordered = [...spans].sort(
    (a, b) => a.startedAt.getTime() - b.startedAt.getTime() || a.spanId.localeCompare(b.spanId),
  );
  const kindOf = new Map(ordered.map((s) => [`${s.traceId}/${s.spanId}`, stepKind(s)] as const));
  const parentOf = new Map(ordered.map((s) => [`${s.traceId}/${s.spanId}`, s.parentSpanId]));
  const labels: NamedSteps["labels"] = new Map([[OTHER_STEP, { kind: "other", label: "Other" }]]);
  const steps: NamedSteps["steps"] = [];
  for (const span of ordered) {
    if (insideLeaf(span, kindOf, parentOf)) continue;
    const kind = kindOf.get(`${span.traceId}/${span.spanId}`) ?? "step";
    const label = kind === "step" ? humanSpanName(span.name) : stepTitle(span);
    const key = `${kind}:${label}`;
    if (!labels.has(key)) labels.set(key, { kind, label });
    steps.push({ span, key });
  }
  return { steps, labels };
}

/** Whether an ancestor in the same trace is a model, tool or search call. */
function insideLeaf(
  span: FlowSpan,
  kindOf: ReadonlyMap<string, StepKind>,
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
  for (const { span, key } of named.steps) {
    const id = span.sessionId ? `session:${span.sessionId}` : `trace:${span.traceId}`;
    const start = span.startedAt.getTime();
    const end = start + Math.max(0, span.durationMs);
    const run = runs.get(id) ?? { steps: [], startMs: start, endMs: end };
    run.steps.push({
      key: keep.has(key) ? key : OTHER_STEP,
      failed: span.statusCode === STATUS_ERROR,
      ms: Math.max(0, span.durationMs),
      endMs: end,
    });
    run.startMs = Math.min(run.startMs, start);
    run.endMs = Math.max(run.endMs, end);
    runs.set(id, run);
  }
  return runs;
}

function tallySteps(
  run: Run,
  steps: Map<string, StepTally>,
  labels: NamedSteps["labels"],
  maxSamples: number,
): void {
  run.steps.forEach((step, i) => {
    const named = labels.get(step.key) ?? { kind: "other" as const, label: "Other" };
    const tally = steps.get(step.key) ?? { ...named, calls: 0, failed: 0, retries: 0, samples: [] };
    tally.calls += 1;
    if (step.failed) tally.failed += 1;
    if (isRetry(run.steps, i)) tally.retries += 1;
    if (tally.samples.length < maxSamples) tally.samples.push(step.ms);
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
    finished: 0,
    runMs: [],
    stepCounts: [],
    steps: shown.map((b) => ({
      key: b.key,
      ...(labels.get(b.key) ?? { kind: "other" as const, label: "Other" }),
      calls: 0,
      failed: 0,
      retries: 0,
      samples: [],
    })),
  };
  shape.runs += 1;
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
    });
  });
  shapes.set(signature, shape);
}

/* -------------------------------- stored --------------------------------- */

function storedStep(key: string, t: StepTally): StoredFlowStep {
  return {
    key,
    kind: t.kind,
    label: t.label,
    calls: t.calls,
    failed: t.failed,
    retries: t.retries,
    medianMs: median(t.samples),
  };
}

function storedShape(s: ShapeTally): StoredFlowShape {
  return {
    runs: s.runs,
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
