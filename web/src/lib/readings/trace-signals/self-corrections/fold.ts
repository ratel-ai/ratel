import { SELF_CORRECTING_KIND } from "@/lib/readings/trace-signals/self-corrections/issues";
import type { DetectedSignal } from "@/lib/readings/trace-signals/signals/types";

/**
 * One failure, one card. A tool that fails and is retried shows on
 * `error_loop`; the self-corrections reading sees the same failures as
 * retries, switches and give-ups, on the tool and on each task that runs it.
 * Before the open list is written:
 *
 * - a tool-level `self_correcting` card on a tool with an `error_loop`, whose
 *   events are only the error kinds (retried, switched, gave up after an
 *   error), is dropped, and its switches and give-ups fold into the
 *   `error_loop` card's metrics (`switched`, `gaveUp`) for its copy;
 * - a task-level `self_correcting` card stays only when its self-corrections
 *   come mostly from more than one tool: when most come from one tool that
 *   already has its own card (`error_loop` or `self_correcting`), it goes.
 *
 * Pure: the compute job calls it on the run's signals, before persisting.
 */

/** Above this share of a task's self-corrections from one tool, the task card repeats that tool's. */
export const ONE_TOOL_SHARE = 0.5;

const num = (value: unknown): number => (typeof value === "number" ? value : 0);

/** Whether a self-correcting card's events are only the error kinds. */
function onlyErrorKinds(metrics: Readonly<Record<string, unknown>>): boolean {
  const errorKinds = num(metrics.retried) + num(metrics.switched) + num(metrics.gaveUp);
  return errorKinds > 0 && errorKinds === num(metrics.events);
}

const isToolLevel = (signal: DetectedSignal): boolean =>
  signal.subjectKind === "tool" || signal.subjectKind === "skill";

export function foldFailureCards(signals: readonly DetectedSignal[]): DetectedSignal[] {
  const loops = new Map(
    signals
      .filter((s) => s.kind === "error_loop" && isToolLevel(s))
      .map((s) => [s.subjectKey, s] as const),
  );
  const folded = new Map<string, DetectedSignal>();
  const dropped = new Set<DetectedSignal>();
  for (const signal of signals) {
    if (signal.kind !== SELF_CORRECTING_KIND || !isToolLevel(signal)) continue;
    const loop = loops.get(signal.subjectKey);
    if (!loop || !onlyErrorKinds(signal.metrics)) continue;
    dropped.add(signal);
    const into = folded.get(loop.subjectKey) ?? loop;
    folded.set(loop.subjectKey, {
      ...into,
      metrics: {
        ...into.metrics,
        switched: num(signal.metrics.switched),
        gaveUp: num(signal.metrics.gaveUp),
      },
    });
  }
  const carded = new Set([
    ...loops.keys(),
    ...signals
      .filter((s) => s.kind === SELF_CORRECTING_KIND && isToolLevel(s) && !dropped.has(s))
      .map((s) => s.subjectKey),
  ]);
  return signals.flatMap((signal) => {
    if (dropped.has(signal)) return [];
    if (signal.kind === SELF_CORRECTING_KIND && signal.subjectKind === "workflow") {
      const tool = signal.metrics.topTool;
      const oneTool = num(signal.metrics.topToolShare) > ONE_TOOL_SHARE;
      if (oneTool && typeof tool === "string" && carded.has(tool)) return [];
    }
    if (signal.kind === "error_loop") return [folded.get(signal.subjectKey) ?? signal];
    return [signal];
  });
}
