"use client";

import { StatusDot } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import type { Column } from "@ratel/design-system/data-table";
import { DotLoader } from "@ratel/design-system/dot-matrix";
import { Pending } from "@ratel/design-system/pending";
import { Skeleton } from "@ratel/design-system/states";
import { Tooltip } from "@ratel/design-system/tooltip";
import { ArrowUpRight, PenLine, RotateCcw } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useState, useTransition } from "react";
import { restoreSignalAction } from "@/app/(console)/project/[projectId]/health/signal-actions";
import { SIGNAL_KIND_ICONS } from "@/components/console/health/kinds";
import { ReadProgress } from "@/components/console/health/v2/Calculating";
import type { DismissedSignal } from "@/lib/readings/trace-signals/dismiss";
import type { EarlyProgress } from "@/lib/readings/trace-signals/signals/early-reading";
import { ISSUE_TONE_LABEL, type IssueRow, type IssueTone } from "@/lib/views/health/issue-rows";
import { DESCRIPTION_FIX_LABEL } from "@/lib/views/health/summary/fix-links";

/** What every list of issues draws: its columns, and the lines under it. */

/** Only what calls for a change now has a color. */
const TONE: Readonly<Record<IssueTone, "danger" | "neutral">> = {
  fix_now: "danger",
  watch: "neutral",
  early: "neutral",
};

/**
 * The columns of an issue list: the issue, its status, its figure, its points when the rows carry
 * them, and its next step. `badge` draws a mark right after a row's title.
 */
export function issueColumns(
  rows: readonly IssueRow[],
  onTurns: (row: IssueRow) => void,
  badge?: (row: IssueRow) => ReactNode,
): readonly Column<IssueRow>[] {
  return [
    {
      id: "issue",
      header: "Issue",
      className: "w-full max-w-0 min-w-40 pl-4",
      cell: (row) => <IssueCell row={row} badge={badge?.(row) ?? null} />,
    },
    {
      id: "status",
      header: "Status",
      width: "7rem",
      className: "max-md:hidden",
      headerClassName: "max-md:hidden",
      cell: (row) => <IssueStatus row={row} />,
    },
    {
      id: "measure",
      header: "Measure",
      align: "right",
      className: "whitespace-nowrap",
      cell: (row) => <FigureCell row={row} />,
    },
    ...(rows.some((row) => row.points !== undefined)
      ? [
          {
            id: "points",
            header: "If fixed",
            width: "5.5rem",
            align: "right" as const,
            className: "max-sm:hidden",
            headerClassName: "max-sm:hidden",
            cell: (row: IssueRow) => <PointsCell points={row.points} />,
          },
        ]
      : []),
    {
      id: "action",
      header: "Next step",
      align: "right",
      cell: (row) => <ActionCell row={row} onTurns={() => onTurns(row)} />,
    },
  ];
}

const LINK =
  "rounded-sm outline-none hover:text-fg hover:underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-focus";

/** The kind's icon, the plain title and the tools it is about; on a phone the status moves under it. Ids only in attributes. */
function IssueCell({ row, badge = null }: { row: IssueRow; badge?: ReactNode }) {
  const [anchor, ...others] = row.anchors;
  const Icon = SIGNAL_KIND_ICONS[row.kind];
  const tools = toolsLine(row);
  return (
    <span
      id={anchor}
      className="flex min-w-0 scroll-mt-24 items-center gap-2.5 py-1.5"
      data-issue-row={row.memberIds[0]}
      data-issue-kind={row.kind}
    >
      {others.map((other) => (
        <span key={other} id={other} className="sr-only" />
      ))}
      <Icon
        aria-hidden
        strokeWidth={1.5}
        className="size-4 shrink-0 text-fg-subtle"
        data-issue-icon={row.kind}
      />
      <span className="flex min-w-0 flex-1 flex-col md:flex-row md:items-baseline md:gap-2.5">
        {badge ? (
          // The mark stays beside the title; a long title is cut before it.
          <span className="flex min-w-0 items-center gap-2 md:max-w-[70%] md:shrink-0">
            <span className="truncate font-medium text-fg">{row.title}</span>
            <span className="shrink-0">{badge}</span>
          </span>
        ) : (
          <span className="truncate font-medium text-fg md:max-w-[70%] md:shrink-0">
            {row.title}
          </span>
        )}
        {tools ? (
          <span
            className="min-w-0 truncate font-mono text-xs text-fg-subtle"
            title={tools}
            data-issue-tools=""
          >
            {tools}
          </span>
        ) : null}
        {/* The status and points columns fold away on a phone; they move here. */}
        <span className="flex items-center gap-2 md:hidden">
          <IssueStatus row={row} />
          {row.points !== undefined && row.points >= 1 ? (
            <span className="text-xs text-fg-subtle tabular-nums sm:hidden">
              +{row.points}&nbsp;{row.points === 1 ? "pt" : "pts"}
            </span>
          ) : null}
        </span>
      </span>
    </span>
  );
}

/** How soon it needs a person: quiet text, with its dot. */
function IssueStatus({ row }: { row: IssueRow }) {
  return (
    <StatusDot
      tone={TONE[row.tone]}
      label={ISSUE_TONE_LABEL[row.tone]}
      className="text-xs whitespace-nowrap text-fg-subtle"
    />
  );
}

/** The tools a row names, as one line; nothing when its title names them already. */
function toolsLine({ tools, title }: IssueRow): string | null {
  if (tools.count) return tools.count;
  const names = tools.shown.map((each) => each.join(" + "));
  if (names.length === 0 || tools.shown.flat().every((name) => title.includes(name))) return null;
  return `${names.join(", ")}${tools.more > 0 ? ` and ${tools.more} more` : ""}`;
}

/** The one number with what it counts beside it; on a narrow screen, a hover away and read aloud. */
function FigureCell({ row }: { row: IssueRow }) {
  return (
    <Tooltip content={row.figure.caption}>
      <span className="inline-flex items-baseline gap-2 whitespace-nowrap">
        <span className="font-medium text-fg tabular-nums">{row.figure.display}</span>
        <span className="text-left text-xs text-fg-subtle max-lg:sr-only lg:w-36 lg:truncate">
          {row.figure.caption}
        </span>
      </span>
    </Tooltip>
  );
}

function ActionCell({ row, onTurns }: { row: IssueRow; onTurns: () => void }) {
  const action = row.action;
  if (action.kind === "description" || action.kind === "fix") {
    const fix = row.fixes.find((each) => each.href === action.href);
    const description = action.kind === "description";
    return (
      <Link
        href={action.href}
        className={buttonVariants({ variant: "ghost", size: "sm" })}
        data-issue-action={action.kind}
      >
        {description ? <PenLine aria-hidden /> : null}
        {description ? DESCRIPTION_FIX_LABEL : "Fix"}
        {fix ? <span className="sr-only">: {fix.title}</span> : null}
        {description ? null : <ArrowUpRight aria-hidden />}
      </Link>
    );
  }
  return (
    <Button variant="ghost" size="sm" onClick={onTurns} data-issue-action={action.kind}>
      {action.kind === "turns" ? "See turns" : "Details"}
      <span className="sr-only">: {row.title}</span>
    </Button>
  );
}

/**
 * What the plan hides, as one quiet line; the map scrolls here when it names a hidden issue.
 * Owned (ADR-0004): the plan is named only with an edition's plans; otherwise the limits are.
 */
export function Locked({
  count,
  upgradeHref,
  plan,
}: {
  count: number;
  upgradeHref: string | null;
  plan: string | null;
}) {
  return (
    <p
      data-signals-locked={count}
      className="mt-3 flex flex-wrap items-center gap-x-2 text-ui text-fg-muted"
    >
      <span>
        {count.toLocaleString("en-US")} more {count === 1 ? "issue" : "issues"}{" "}
        {plan ? `on ${plan}.` : "outside this project's limits."}
      </span>
      {upgradeHref ? (
        <Link href={upgradeHref} className={cn(LINK, "text-fg")}>
          See plans
        </Link>
      ) : null}
    </p>
  );
}

/** Slow tools hidden as slow by design, each with "Show again". */
export function Dismissed({
  projectId,
  dismissed,
}: {
  projectId: string;
  dismissed: readonly DismissedSignal[];
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div
      data-signals-dismissed={dismissed.length}
      className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-ui text-fg-muted"
    >
      <Pending when={pending} reach="body" />
      <span>Hidden as slow by design:</span>
      {dismissed.map((item) => (
        <span key={item.id} className="inline-flex items-center gap-1.5">
          <span className="font-mono text-xs text-fg">{item.label}</span>
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() =>
              start(async () => {
                setError(null);
                const result = await restoreSignalAction(projectId, item.id);
                if (!result.ok) setError(result.message);
              })
            }
          >
            <RotateCcw aria-hidden />
            Show again<span className="sr-only">: {item.label}</span>
          </Button>
        </span>
      ))}
      {error ? (
        <span role="alert" className="text-danger">
          {error}
        </span>
      ) : null}
    </div>
  );
}

/** What fixing the row wins back on the Health score; under a point reads as a dash. */
function PointsCell({ points }: { points: number | undefined }) {
  if (points === undefined) return null;
  if (points < 1)
    return (
      <span className="text-ui text-fg-faint tabular-nums" title="Less than a point">
        -
      </span>
    );
  return (
    <span
      className="text-ui whitespace-nowrap text-fg-muted tabular-nums"
      data-issue-points={points}
    >
      +{points}&nbsp;{points === 1 ? "pt" : "pts"}
    </span>
  );
}

/**
 * Under an early reading's list (RC-225): faint rows where more issues may
 * land, the loader that means work is in progress, and how far the reading
 * has got. The list above is as of now.
 */
export function StillReading({
  progress,
  empty = false,
}: {
  progress: EarlyProgress | null;
  empty?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-3",
        empty ? "rounded-lg border border-line p-4" : "mt-3 border-t border-line pt-4",
      )}
      data-health-still-reading=""
    >
      <div aria-hidden className="flex flex-col gap-2 px-4 opacity-60">
        <Skeleton className="h-4 w-2/5" />
        <Skeleton className="h-4 w-1/4" />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4">
        <span className="inline-flex items-center gap-2 text-ui text-fg-muted">
          <DotLoader size="sm" label="Reading the rest of your runs" />
          {empty
            ? "Nothing stands out yet. Still reading the rest of your runs."
            : "More issues may appear as we read the rest."}
        </span>
        {progress ? <ReadProgress progress={progress} /> : null}
      </div>
    </div>
  );
}
