"use client";

import type { Tone } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import { TASK_COLOR_CLASSES } from "@ratel/design-system/task-colors";
import { fixProblem, titleParts } from "@/lib/views/fixes/measured";
import { fixSavingsText } from "@/lib/views/fixes/period";
import type {
  EvidenceStrength,
  Fix,
  FixEffect,
  FixEvidence,
  FixGain,
} from "@/lib/views/fixes/types";
import { FIX_KIND_ICONS } from "./kind-icons";
import { useSavingsPeriod } from "./url";

/**
 * The table's cells and the panel's small readings, shared so a fix reads
 * the same in both places. No state, no hooks.
 */

/** The kind's mark and the verb-first title, on one line; the why lives in the Panel. */
export function FixTitleCell({ fix }: { fix: Pick<Fix, "kind" | "short"> }) {
  const Icon = FIX_KIND_ICONS[fix.kind];
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <Icon
        aria-hidden
        strokeWidth={1.5}
        data-fix-kind={fix.kind}
        className="size-4 shrink-0 text-fg-muted"
      />
      <span className="min-w-0 truncate font-medium text-fg">{fix.short}</span>
    </span>
  );
}

/** Second-line items before "+N". */
const CONTEXT_SHOWN = 2;

/**
 * `consoleRevamp` (Gian's `FixTitle`): the kind's mark, the full title with
 * each tool name in mono, never cut; under it, quieter, the task and the
 * intent it serves. The kind's name is the mark's label, for screen readers.
 */
export function FixTitle({ fix }: { fix: Pick<Fix, "kind" | "kindLabel" | "title" | "subject"> }) {
  const Icon = FIX_KIND_ICONS[fix.kind];
  const parts = titleParts(
    fix.title,
    fix.subject.tools.map((tool) => tool.label),
  );
  const task = fix.subject.tasks[0] ?? null;
  const context = [
    ...(task ? [task.label] : []),
    ...fix.subject.topics.map((topic) => topic.label),
  ];
  const more =
    Math.max(0, context.length - CONTEXT_SHOWN) + Math.max(0, fix.subject.tasks.length - 1);
  return (
    <span className="flex min-w-0 items-start gap-2.5" data-fix-title="">
      <Icon
        aria-label={fix.kindLabel}
        role="img"
        strokeWidth={1.5}
        data-fix-kind={fix.kind}
        className="mt-0.5 size-4 shrink-0 text-fg-muted"
      />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="block font-medium text-fg">
          {parts.map((part, index) =>
            part.name ? (
              <code key={index} className="font-mono text-[0.92em] font-normal break-words">
                {part.text}
              </code>
            ) : (
              <span key={index}>{part.text}</span>
            ),
          )}
        </span>
        {context.length > 0 ? (
          <span className="flex min-w-0 items-center gap-2 text-xs text-fg-subtle">
            {task ? (
              <span
                aria-hidden
                className={cn(
                  "size-2 shrink-0 rounded-[2px]",
                  TASK_COLOR_CLASSES[task.color ?? "neutral"].bg,
                )}
              />
            ) : null}
            {context.slice(0, CONTEXT_SHOWN).map((label, index) => (
              <span
                key={`${index}:${label}`}
                className={cn("min-w-0 truncate", index === 0 && task && !task.label.includes(" ") ? "font-mono" : null)}
              >
                {label}
              </span>
            ))}
            {more > 0 ? <span className="shrink-0 tabular-nums">+{more}</span> : null}
          </span>
        ) : null}
      </span>
    </span>
  );
}

/** `consoleRevamp`: the problem the fix removes, in Agent health's words, and its figure in its own column. */
export function ProblemValue({ fix }: { fix: Pick<Fix, "issues" | "why"> }) {
  const problem = fixProblem(fix);
  if (!problem) return <span className="line-clamp-2 text-fg-muted">{fix.why}</span>;
  return <span className="text-fg-muted">{problem.label}</span>;
}

export function ProblemFigure({ fix }: { fix: Pick<Fix, "issues"> }) {
  const figure = fixProblem(fix)?.figure ?? null;
  return figure ? (
    <span className="font-medium text-fg tabular-nums">{figure}</span>
  ) : (
    <span className="text-fg-faint">–</span>
  );
}

/** Show the measured savings as plain text in rows and Panels. */
export function EffectValue({
  effect,
  gain,
  className,
}: {
  effect: FixEffect | null;
  gain?: FixGain | null;
  className?: string;
}) {
  const [period] = useSavingsPeriod();
  const text = gain === undefined ? effect?.value : fixSavingsText(gain, period);
  return (
    <span
      className={cn(text ? "text-fg tabular-nums" : "text-fg-subtle", className)}
      data-effect={effect?.tone}
    >
      {text ?? "Not measured"}
    </span>
  );
}

/** Evidence as status (DESIGN.md, Color): strong is green, solid blue, early gray, always with its word. */
export const EVIDENCE_TONE: Readonly<Record<EvidenceStrength, Exclude<Tone, "accent">>> = {
  strong: "success",
  solid: "info",
  early: "neutral",
};

const EVIDENCE_DOT: Readonly<Record<EvidenceStrength, string>> = {
  strong: "bg-success",
  solid: "bg-info",
  early: "bg-fg-faint",
};

const EVIDENCE_TEXT: Readonly<Record<EvidenceStrength, string>> = {
  strong: "text-success",
  solid: "text-info",
  early: "text-fg-subtle",
};

/** Evidence in a dot and its word, both in the strength's color. */
export function EvidenceValue({
  evidence,
  className,
}: {
  evidence: Pick<FixEvidence, "strength" | "label"> | null;
  className?: string;
}) {
  if (!evidence) return <span className="text-fg-faint">–</span>;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap",
        EVIDENCE_TEXT[evidence.strength],
        className,
      )}
      data-evidence={evidence.strength}
    >
      <span
        aria-hidden
        className={cn("size-1.5 shrink-0 rounded-full", EVIDENCE_DOT[evidence.strength])}
      />
      {evidence.label}
    </span>
  );
}
