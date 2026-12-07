import type {
  FlowStepKind,
  StoredFlowStep,
  StoredFlows,
} from "@/lib/readings/trace-signals/flows/types";
import { buildIntentFlow, type IntentFlowLayout } from "@/lib/views/tasks/flow-layout";

/**
 * The Flows page (RAT-1787) from a signal run's `summary.flows`: the commonest flows with their
 * steps, every step's numbers, and how runs move between steps. Pure. No project kind: the page
 * shows the step types the spans hold, and asks for nothing they do not.
 */

/** What each kind of step reads as, as the Traces view says it. */
export const FLOW_STEP_KIND_LABEL: Readonly<Record<FlowStepKind, string>> = {
  model: "Model call",
  tool: "Tool call",
  search: "Search",
  agent: "Agent step",
  step: "Step",
  other: "Other steps",
};

export interface FlowStepView {
  key: string;
  kind: FlowStepKind;
  kindLabel: string;
  label: string;
  calls: number;
  failures: number;
  /** Failures over calls; null without a call. */
  failureShare: number | null;
  retries: number;
  medianMs: number;
  /**
   * Its own time, less the steps inside it, when that differs from the total by a tenth or more
   * (an agent's root encloses its calls); null otherwise or on an older reading.
   */
  ownMs: number | null;
}

export interface FlowShapeView {
  /** The shape's steps joined, for its title and its key. */
  title: string;
  runs: number;
  /** The conversations its turns came from; null on an older reading. */
  conversations: number | null;
  /** This shape's runs over all runs read. */
  runShare: number;
  finished: number;
  finishShare: number;
  medianMs: number;
  medianSteps: number;
  steps: FlowStepView[];
}

export interface FlowHopView {
  from: FlowStepView;
  to: FlowStepView;
  runs: number;
  /** This hop's runs over every hop out of `from`. */
  shareOfFrom: number;
}

export type FlowsPageModel =
  | { state: "not_read"; projectId: string }
  | { state: "unavailable"; projectId: string }
  | { state: "empty"; projectId: string; readAt: Date }
  | {
      state: "ready";
      projectId: string;
      readAt: Date;
      runs: number;
      conversations: number | null;
      finishShare: number;
      truncated: boolean;
      kinds: { kind: FlowStepKind; label: string; calls: number }[];
      shapes: FlowShapeView[];
      steps: FlowStepView[];
      hops: FlowHopView[];
      /** The hops as the Tasks page draws them: a column per usual step, an arrow per hop. */
      diagram: IntentFlowLayout;
    };

/** A hop drawn on the diagram holds at least this share of the runs leaving its step. */
export const DIAGRAM_MIN_SHARE = 0.2;

/** Hops shown on the page, commonest first. */
export const HOPS_SHOWN = 30;

export function buildFlowsPage(
  projectId: string,
  flows: StoredFlows | null,
  readAt: Date | null,
): FlowsPageModel {
  if (!flows || !readAt) return { state: "not_read", projectId };
  if (flows.runs === 0) return { state: "empty", projectId, readAt };

  const steps = flows.steps.map(stepView);
  const byKey = new Map(steps.map((s) => [s.key, s]));
  const outOf = new Map<string, number>();
  for (const hop of flows.transitions) outOf.set(hop.from, (outOf.get(hop.from) ?? 0) + hop.n);
  const hops = flows.transitions.flatMap((hop): FlowHopView[] => {
    const from = byKey.get(hop.from);
    const to = byKey.get(hop.to);
    if (!from || !to) return [];
    return [{ from, to, runs: hop.n, shareOfFrom: hop.n / (outOf.get(hop.from) || 1) }];
  });
  const shapes = flows.shapes.map(
    (shape): FlowShapeView => ({
      title: shape.steps.map((s) => s.label).join(" > "),
      runs: shape.runs,
      conversations: shape.conversations ?? null,
      runShare: shape.runs / flows.runs,
      finished: shape.finished,
      finishShare: shape.runs ? shape.finished / shape.runs : 0,
      medianMs: shape.medianMs,
      medianSteps: shape.medianSteps,
      steps: shape.steps.map(stepView),
    }),
  );
  const shownRuns = flows.shapes.reduce((sum, s) => sum + s.runs, 0);
  const shownFinished = flows.shapes.reduce((sum, s) => sum + s.finished, 0);

  return {
    state: "ready",
    projectId,
    readAt,
    runs: flows.runs,
    conversations: flows.conversations ?? null,
    finishShare: shownRuns ? shownFinished / shownRuns : 0,
    truncated: flows.truncated === true,
    kinds: kindsOf(steps),
    shapes,
    steps,
    hops: hops.slice(0, HOPS_SHOWN),
    diagram: buildIntentFlow(
      {
        edges: flows.transitions.map((t) => ({
          a: t.from,
          b: t.to,
          n: t.n,
          na: outOf.get(t.from) ?? t.n,
        })),
        tools: flows.steps.map((s) => ({ toolId: s.key, n: s.calls })),
        names: Object.fromEntries(flows.steps.map((s) => [s.key, s.label])),
      },
      { minP: DIAGRAM_MIN_SHARE },
    ),
  };
}

function stepView(step: StoredFlowStep): FlowStepView {
  return {
    key: step.key,
    kind: step.kind,
    kindLabel: FLOW_STEP_KIND_LABEL[step.kind],
    label: step.label,
    calls: step.calls,
    failures: step.failed,
    failureShare: step.calls ? step.failed / step.calls : null,
    retries: step.retries,
    medianMs: step.medianMs,
    ownMs: ownTime(step),
  };
}

/** Own time differs enough from the total to be worth saying. */
const OWN_TIME_GAP = 0.1;

function ownTime(step: StoredFlowStep): number | null {
  const own = step.medianOwnMs;
  if (own === undefined || step.medianMs <= 0) return null;
  return step.medianMs - own >= step.medianMs * OWN_TIME_GAP ? own : null;
}

/** The kinds of step the project's spans hold, busiest first: what the page is about. */
function kindsOf(
  steps: readonly FlowStepView[],
): { kind: FlowStepKind; label: string; calls: number }[] {
  const calls = new Map<FlowStepKind, number>();
  for (const step of steps) calls.set(step.kind, (calls.get(step.kind) ?? 0) + step.calls);
  return [...calls.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([kind, n]) => ({ kind, label: FLOW_STEP_KIND_LABEL[kind], calls: n }));
}
