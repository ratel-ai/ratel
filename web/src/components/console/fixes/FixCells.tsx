"use client";

import type { Tone } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import { Tooltip } from "@ratel/design-system/tooltip";
import {
  CircleDollarSign,
  CircleX,
  ClipboardCheck,
  Clock,
  Hash,
  type LucideIcon,
  Repeat,
  Upload,
} from "lucide-react";
import type { ReactNode } from "react";
import { fixSavingsParts, fixSavingsText, type SavingsMeasure } from "@/lib/views/fixes/period";
import {
  evidenceCells,
  measuredEffect,
  problemFigure,
  type TestMeasures,
  titleParts,
} from "@/lib/views/fixes/review";
import type {
  EvidenceStrength,
  Fix,
  FixEffect,
  FixEvidence,
  FixGain,
} from "@/lib/views/fixes/types";
import {
  costMove,
  costText,
  gainPoints,
  type IssueGain,
  rateText,
} from "@/lib/views/health/task-issues/gain";
import { ClipboardCoin } from "./effect-icons";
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

/** The verb-first title with the tools it names in mono, so two fixes of one kind never read alike. */
export function FixTitle({
  fix,
  className,
}: {
  fix: Pick<Fix, "kind" | "title" | "subject">;
  className?: string;
}) {
  const parts = titleParts(
    fix.title,
    fix.subject.tools.map((tool) => tool.label),
  );
  return (
    <span className={className} data-fix-kind={fix.kind}>
      {parts.map((part, index) =>
        part.tool ? (
          <span key={index} className="font-mono text-[0.9375em] font-normal tracking-[-0.02em]">
            {part.text}
          </span>
        ) : (
          part.text
        ),
      )}
    </span>
  );
}

/** The problem a row's fix removes: what it counts, then its one number at the right; a dash when nothing was counted. */
export function ProblemValue({
  fix,
  className,
}: {
  fix: Pick<Fix, "kind" | "issues" | "detail" | "evidence">;
  className?: string;
}) {
  const problem = problemFigure(fix);
  if (!problem) return <span className="text-fg-faint">–</span>;
  return (
    <span
      className={cn("flex min-w-0 items-baseline justify-between gap-4", className)}
      data-problem=""
    >
      <span className="min-w-0 truncate text-fg-muted">{problem.caption}</span>
      <span className="shrink-0 font-medium text-fg tabular-nums">{problem.display}</span>
    </span>
  );
}

/**
 * What a test on past runs says to expect, bold: a tool to build in task completion and cost per
 * successful task; the cases a sandbox test fixed and regressed ("3 fixed ·
 * 0 regressed"), else the savings over the URL's period, else a replay of past searches ("+46 pts
 * found"), else a fix eval's passes before and after ("4 → 7 of 10 passed"). A dash when nothing
 * was measured, never a guess. With `icons` (`sessionIssues`), savings show one icon per measure.
 */
export function MeasuredEffectValue({
  fix,
  icons = false,
  className,
  measures,
}: {
  fix: Pick<Fix, "id" | "source" | "detail" | "effect" | "gain" | "taskGain">;
  icons?: boolean;
  className?: string;
  /** The fixes' sandbox tests and evals (`testMeasures`). */
  measures?: TestMeasures;
}) {
  const [period] = useSavingsPeriod();
  const measured = measuredEffect(fix, period, measures);
  if (measured?.kind === "cases")
    return (
      <span
        className={cn("font-medium tabular-nums", className)}
        data-test-cases=""
        title={`${measured.compared} cases compared in the sandbox test`}
      >
        <span className="text-fg">{measured.fixed} fixed</span>
        <span className="text-fg-subtle"> · </span>
        <span className={measured.regressed > 0 ? "text-danger" : "text-fg"}>
          {measured.regressed} regressed
        </span>
      </span>
    );
  if (measured?.kind === "tasks") return <TaskEffect gain={measured.gain} className={className} />;
  if (measured?.kind === "eval")
    return (
      <span
        className={cn("font-medium text-fg tabular-nums", className)}
        data-eval-passes={measured.verdict}
      >
        {measured.before} → {measured.after}{" "}
        <span className="text-fg-subtle">of {measured.total} passed</span>
      </span>
    );
  if (measured?.kind === "savings")
    return (
      <EffectValue
        effect={fix.effect}
        gain={fix.gain}
        icons={icons}
        className={cn("font-medium", className)}
      />
    );
  if (measured?.kind === "replay")
    return (
      <span
        className={cn(
          "font-medium tabular-nums",
          measured.direction === "down" ? "text-danger" : "text-fg",
          className,
        )}
        data-replay={measured.direction}
      >
        {measured.delta} <span className="text-fg-subtle">found</span>
      </span>
    );
  return (
    <span className={cn("text-fg-faint", className)}>
      <span aria-hidden>–</span>
      <span className="sr-only">Not measured</span>
    </span>
  );
}

/**
 * What a tested fix is expected to do for the tasks: a checked clipboard with the points of
 * task completion, the same clipboard with a coin with
 * how much one successful task costs less. Not the marks of the
 * savings (`MEASURES`): those count calls, tokens and money, these the tasks. The two
 * figures before and after are in each tooltip.
 */
function TaskEffect({ gain, className }: { gain: IssueGain; className?: string }) {
  const { completion, cost } = gain;
  const move = cost && costMove(cost);
  const parts = [
    ...(completion && gainPoints(completion) > 0
      ? [
          {
            id: "completion",
            icon: ClipboardCheck,
            label: "Task completion",
            value: `+${gainPoints(completion)} pts`,
            range: `${rateText(completion.from)} → ${rateText(completion.to)}`,
            good: true,
          },
        ]
      : []),
    ...(cost && move
      ? [
          {
            id: "cost",
            icon: ClipboardCoin,
            label: "Cost per successful task",
            value: `${move.lower ? "↓" : "↑"}${move.share}`,
            range: `${costText(cost.from)} → ${costText(cost.to)}`,
            good: move.lower,
          },
        ]
      : []),
  ];
  if (parts.length === 0) return <span className={cn("text-fg-subtle", className)}>No change</span>;
  return (
    <span
      className={cn("inline-flex flex-wrap items-center gap-1 align-middle", className)}
      data-task-effect=""
    >
      {parts.map(({ id, icon, label, value, range, good }) => (
        <EffectIcon key={id} id={id} icon={icon} label={label} read={`${label} ${value}, ${range}`}>
          <span className={good ? "text-success" : "text-danger"}>{value}</span>
          <span className="text-fg-muted">{range}</span>
        </EffectIcon>
      ))}
    </span>
  );
}

/** One measure as its icon: its figure shows on hover and on focus, and is read out to a screen reader. */
function EffectIcon({
  id,
  icon: Icon,
  label,
  read,
  children,
}: {
  id: string;
  icon: LucideIcon;
  label: string;
  /** What a screen reader says. */
  read: string;
  /** The figure in the tooltip. */
  children: ReactNode;
}) {
  return (
    <Tooltip
      content={
        <span className="flex items-center gap-2 whitespace-nowrap tabular-nums">
          <span className="text-fg-muted">{label}</span>
          {children}
        </span>
      }
    >
      <span
        tabIndex={0}
        className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted outline-none transition-colors duration-120 hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
        data-effect-measure={id}
      >
        <Icon aria-hidden strokeWidth={1.5} className="size-4" />
        <span className="sr-only">{read}</span>
      </span>
    </Tooltip>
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
  const text = gain === undefined ? effect?.value : (fixSavingsText(gain, period) ?? effect?.value);
  return (
    <span
      className={cn("text-fg tabular-nums", !text && "text-fg-faint", className)}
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
        const { icon, label } = MEASURES[part.measure];
        return (
          <EffectIcon
            key={part.measure}
            id={part.measure}
            icon={icon}
            label={label}
            read={`${part.text} ${parts.period}`}
          >
            <span>
              {part.value} {parts.period}
            </span>
          </EffectIcon>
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

/** Evidence in a row: three cells, more filled with more times seen, and its word. Quiet, as every row has one. */
export function EvidenceBar({
  evidence,
  className,
}: {
  evidence: Pick<FixEvidence, "strength" | "label"> | null;
  className?: string;
}) {
  if (!evidence) return <span className="text-fg-faint">–</span>;
  const filled = evidenceCells(evidence.strength);
  return (
    <span
      className={cn("inline-flex items-center gap-2 whitespace-nowrap text-fg-subtle", className)}
      data-evidence={evidence.strength}
    >
      <span aria-hidden className="inline-flex gap-[2px]">
        {[1, 2, 3].map((cell) => (
          <span
            key={cell}
            className={cn("size-1.5", cell <= filled ? "bg-fg-muted" : "bg-mark-faint")}
          />
        ))}
      </span>
      {evidence.label}
    </span>
  );
}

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
