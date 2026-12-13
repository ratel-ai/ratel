"use client";

import type { Tone } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import { TASK_COLOR_CLASSES } from "@ratel/design-system/task-colors";
import { Tooltip } from "@ratel/design-system/tooltip";
import {
  CircleDollarSign,
  CircleX,
  Clock,
  Hash,
  type LucideIcon,
  Repeat,
  Upload,
} from "lucide-react";
import { fixProblem, titleParts } from "@/lib/views/fixes/measured";
import { fixSavingsParts, fixSavingsText, type SavingsMeasure } from "@/lib/views/fixes/period";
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

/** Second-line items before "+N". */
const CONTEXT_SHOWN = 2;

/**
 * Gian's `FixTitle`: the kind's mark, the full title with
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
                className={cn(
                  "min-w-0 truncate",
                  index === 0 && task && !task.label.includes(" ") ? "font-mono" : null,
                )}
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

/** The problem the fix removes, in Agent health's words, and its figure in its own column. */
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

/** Show the measured savings as plain text in rows and Panels; with `icons`, each figure behind its measure's icon. */
export function EffectValue({
  effect,
  gain,
  icons = false,
  className,
}: {
  effect: FixEffect | null;
  gain?: FixGain | null;
  /** Each figure with its icon in place of its words, the words kept for a tooltip (`sessionIssues`). */
  icons?: boolean;
  className?: string;
}) {
  const [period] = useSavingsPeriod();
  const parts = icons && gain !== undefined ? fixSavingsParts(gain, period) : null;
  if (parts) return <EffectIcons parts={parts} tone={effect?.tone} className={className} />;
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

/**
 * Each measure as a lucide icon (DESIGN.md, Icons), the ones the console already uses: a failed
 * call is the circled x of a failing task, waiting a clock, cost a coin.
 */
const MEASURES: Readonly<Record<SavingsMeasure, { icon: LucideIcon; label: string }>> = {
  failed: { icon: CircleX, label: "Failed calls" },
  extra: { icon: Repeat, label: "Extra calls" },
  resent: { icon: Upload, label: "Sent again" },
  tokens: { icon: Hash, label: "Tokens" },
  cost: { icon: CircleDollarSign, label: "Cost" },
  waiting: { icon: Clock, label: "Waiting" },
};

/** The effect as one icon per measure; its figure is in the icon's tooltip and read out to a screen reader. */
function EffectIcons({
  parts,
  tone,
  className,
}: {
  parts: NonNullable<ReturnType<typeof fixSavingsParts>>;
  tone: FixEffect["tone"] | undefined;
  className?: string;
}) {
  return (
    <span
      className={cn("inline-flex flex-wrap items-center gap-1", className)}
      data-effect={tone}
      data-effect-icons=""
    >
      {parts.parts.map((part) => {
        const { icon: Icon, label } = MEASURES[part.measure];
        return (
          <Tooltip
            key={part.measure}
            content={
              <span className="flex items-center gap-2 whitespace-nowrap">
                <span className="text-fg-muted">{label}</span>
                <span className="tabular-nums">
                  {part.value} {parts.period}
                </span>
              </span>
            }
          >
            <span
              tabIndex={0}
              className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted outline-none transition-colors duration-120 hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
              data-effect-measure={part.measure}
            >
              <Icon aria-hidden strokeWidth={1.5} className="size-4" />
              <span className="sr-only">{`${part.text} ${parts.period}`}</span>
            </span>
          </Tooltip>
        );
      })}
    </span>
  );
}

/**
 * The effect in the Panel (`sessionIssues`): each measure's icon with its figure in words, then the
 * period once. Without measures, the effect's own words.
 */
export function EffectList({
  effect,
  gain,
  className,
}: {
  effect: FixEffect | null;
  gain: FixGain | null;
  className?: string;
}) {
  const [period] = useSavingsPeriod();
  const parts = fixSavingsParts(gain, period);
  // A fix measured some other way (a replay of past searches) keeps its own words.
  if (!parts) return <EffectValue effect={effect} className={cn("text-ui", className)} />;
  return (
    <div
      className={cn("flex flex-wrap items-center gap-x-4 gap-y-1.5 text-ui", className)}
      data-effect-list=""
    >
      {parts.parts.map((part) => {
        const { icon: Icon, label } = MEASURES[part.measure];
        return (
          <span
            key={part.measure}
            className="inline-flex items-center gap-1.5 text-fg tabular-nums"
            data-effect-measure={part.measure}
          >
            <Icon aria-label={label} strokeWidth={1.5} className="size-4 shrink-0 text-fg-muted" />
            {part.text}
          </span>
        );
      })}
      <span className="text-fg-subtle">{parts.period}</span>
    </div>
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
