"use client";

import { StatusDot, type Tone } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { FilterBar, FilterChip } from "@ratel/design-system/filter-bar";
import { Panel, usePeek } from "@ratel/design-system/panel";
import { stepIndex } from "@ratel/design-system/peek";
import { Section } from "@ratel/design-system/section";
import { Select } from "@ratel/design-system/select";
import { EmptyState } from "@ratel/design-system/states";
import { SegmentedControl } from "@ratel/design-system/tabs";
import { toast } from "@ratel/design-system/toast";
import { ArrowUpRight, CircleCheck, SearchX } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useMemo, useState, useTransition } from "react";
import {
  decideSessionIssueFixAction,
  dismissDraftedFixAction,
  reopenSessionIssueFixAction,
  setFixArchivedAction,
} from "@/app/(console)/project/[projectId]/improvement/fixes/actions";
import { ArchiveButton } from "@/components/console/archive/ArchiveButton";
import { useUntilRead } from "@/components/console/archive/use-until-read";
import { EvalBadgeValue } from "@/components/console/eval-gate/EvalBadge";
import { EvalGateSection } from "@/components/console/eval-gate/EvalGateSection";
import type { FixStageView } from "@/lib/agents/fix-requests/view";
import { formatTimestamp } from "@/lib/synthesis/traces/format";
import { changeOf } from "@/lib/views/eval-gate/change";
import { nothingToSimulate } from "@/lib/views/eval-gate/method";
import type { EvalBadge } from "@/lib/views/eval-gate/types";
import { evalHref } from "@/lib/views/eval-gate/view";
import { publishTargetOf } from "@/lib/views/fix-requests/handoff";
import { type Acted, withActed } from "@/lib/views/fixes/acted";
import type { FixRef } from "@/lib/views/fixes/archive";
import { handoffOf } from "@/lib/views/fixes/copy";
import { FIX_GROUP_TITLES, type FixGroup } from "@/lib/views/fixes/groups";
import { descriptionHref, type FixFilters, hasFilters, NO_FILTERS } from "@/lib/views/fixes/href";
import {
  parseReleaseFilter,
  pickRelease,
  pickSide,
  type ReleaseMark,
  type ReleaseSide,
  releaseOptions,
} from "@/lib/views/fixes/release";
import {
  filterOptions,
  isTested,
  problemFigure,
  splitByTest,
  type TestMeasures,
  testMeasures,
} from "@/lib/views/fixes/review";
import { filterFixes, findFix } from "@/lib/views/fixes/select";
import { type FixVerdict, weekly } from "@/lib/views/fixes/session-effect";
import { type FixShipped, shippedFor, shippedLabel } from "@/lib/views/fixes/shipped";
import type { Fix, FixesModel } from "@/lib/views/fixes/types";
import { relativeTimeLabel } from "@/lib/views/intents/adaptive-view";
import { settle } from "@/lib/views/quality/suggestions";
import { CopyChangeButton } from "./CopyChangeButton";
import { AffectsPins } from "./FixAffects";
import { EvidenceBar, FixTitle, FixTitleCell, MeasuredEffectValue, ProblemValue } from "./FixCells";
import { FixDetail } from "./FixDetail";
import { FixRequestBlock, FixStageChip, MissingFixNotice } from "./FixRequestBlock";
import type { FixReview } from "./FixReview";
import { FixTestBlock } from "./FixTestBlock";
import { FIX_KIND_ICONS } from "./kind-icons";
import { MarkShippedButton } from "./MarkShippedButton";
import { useFixFilters } from "./url";

/** The value the "everything" option carries; the URL leaves the filter out. */
/** The Before · During · After switch beside a picked release (RAT-2221). */
const RELEASE_SIDES: { value: ReleaseSide; label: string }[] = [
  { value: "before", label: "Before" },
  { value: "during", label: "During" },
  { value: "after", label: "After" },
];

const ALL = "all";

/**
 * Proven fixes (`sessionIssues`): a row has no copy button, since the instructions for a coding
 * agent are in the fix's Panel. Each table says where they are.
 */
const PROVEN_LINE = "Open a fix for the instructions for your coding agent.";

/** An applied fix's verdict as status: working is green, still happening a warning, the rest neutral. */
const VERDICT_TONE: Readonly<Record<FixVerdict, Exclude<Tone, "accent">>> = {
  working: "success",
  better: "warning",
  same: "warning",
  worse: "danger",
  early: "neutral",
};

/** What a row's one action says, per table: the same on every row of it. */
const ROW_ACTION: Readonly<Record<FixGroup, string>> = {
  descriptions: "Update description",
  prompts: "Review the change",
  tools: "Copy prompt",
  skills: "Copy prompt",
  ranking: "Copy prompt",
};

/**
 * The fixes as tables by what you do (DESIGN.md, Lists): descriptions to
 * update (on Quality › Descriptions, where Apply lives), changes to your
 * tools, skills to add and ranking settings, each biggest effect first. A
 * row is its kind's mark, the verb-first title, what it touches as pins, one
 * effect, the evidence and one action, the same on every row of its table.
 * Filters (kind, task and release as menus, tool and intent as chips) and the
 * open fix (`?peek=`) live in the URL.
 */
export function FixesList({
  model,
  now,
  evalBadges = null,
  shipped = null,
  taskSimulations = false,
  archive = false,
  releases = [],
  requests = null,
  review = null,
}: {
  model: FixesModel;
  now: string;
  /** Each fix's eval gate, by fix id; null shows no column and no section. */
  evalBadges?: Readonly<Record<string, EvalBadge>> | null;
  /** Each shipped fix's newest shipment, by fix id (RC-72); null when none. */
  shipped?: Readonly<Record<string, FixShipped>> | null;
  taskSimulations?: boolean;
  /** `sessionIssues`: "Dismiss" reads "Archive", and its toast offers Undo. Off, as before. */
  archive?: boolean;
  /** The project's releases, oldest first; empty shows no release menu. */
  releases?: readonly ReleaseMark[];
  /** Each fix's stage and requests (`fixRequests`, RTL-2302); null when the switch is off. */
  requests?: Readonly<Record<string, FixStageView>> | null;
  /** The panel's example-first view (`fixRequests`, RTL-2306); null when the switch is off. */
  review?: FixReview | null;
}) {
  const router = useRouter();
  const peek = usePeek();
  const [filters, setFilters, hrefWith] = useFixFilters();
  const [, startTransition] = useTransition();
  // What was done here and not yet read again; a new read (after Put back, too) says it all.
  const [acted, setActed] = useUntilRead<ReadonlyMap<string, Acted>>(model, () => new Map());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [lastId, setLastId] = useState<string | null>(null);
  const at = useMemo(() => new Date(now), [now]);

  const lists = useMemo(() => withActed(model, acted, new Date().toISOString()), [model, acted]);
  const open = filterFixes(lists.open, filters, releases);
  const applied = filterFixes(lists.applied, filters, releases);
  // A finished sandbox test or eval of a fix measured it too (RTL-2304).
  const measures = useMemo(
    () =>
      testMeasures({
        tests: Object.fromEntries(
          Object.entries(requests ?? {}).map(([id, view]) => [id, view.test]),
        ),
        evals: evalBadges ?? {},
      }),
    [requests, evalBadges],
  );
  // What a test on past runs measured comes first: it is the quickest to say yes to.
  const { tested, untested } = splitByTest(open, measures);
  // Session issues' fixes marked applied, each measured; one just reopened leaves until the list is read again.
  const measured = filterFixes(
    (model.measured ?? []).filter((fix) => !acted.has(fix.id)),
    filters,
  );
  const ordered = [...tested, ...untested, ...measured];
  const current = findFix([...lists.open, ...lists.applied, ...measured], peek.id);
  const showing =
    current ?? findFix([...model.open, ...model.applied, ...(model.measured ?? [])], lastId);

  const openRow = (id: string) => {
    setLastId(id);
    peek.open(id);
  };
  const step = (direction: 1 | -1) => {
    const index = current ? ordered.findIndex((fix) => fix.id === current.id) : -1;
    const next = ordered[stepIndex(index, direction, ordered.length)];
    if (next) openRow(next.id);
  };

  const mark = (id: string, state: Acted | null) =>
    setActed((previous) => {
      const next = new Map(previous);
      if (state === null) next.delete(id);
      else next.set(id, state);
      return next;
    });
  const setBusyRow = (id: string, on: boolean) =>
    setBusy((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  /** A tool to build, as archiving names it: it has no stored row, only its id's hash. */
  const abilityRef = (fix: Fix): FixRef => ({
    kind: "ability_fix",
    subjectKey: fix.id.slice("ability:".length),
  });

  /** Dismiss a drafted change, or archive a tool to build: the row leaves at once and comes back, with the reason, if the server says no. */
  const dismiss = (fix: Fix) => {
    const before = acted.get(fix.id) ?? null;
    setBusyRow(fix.id, true);
    // Its panel closes with it rather than waiting on a fix that is gone.
    if (current?.id === fix.id) peek.close();
    mark(fix.id, "dismissed");
    startTransition(async () => {
      const outcome = await settle(() =>
        fix.source === "ability"
          ? setFixArchivedAction(model.projectId, abilityRef(fix), true)
          : dismissDraftedFixAction(model.projectId, fix.sourceId),
      );
      setBusyRow(fix.id, false);
      if (!outcome.ok) {
        mark(fix.id, before);
        toast({ title: "Couldn't dismiss the fix", description: outcome.message, tone: "danger" });
        return;
      }
      toast(
        archive
          ? {
              title: "Fix archived",
              description: "Find it under Archived to unarchive it.",
              action: {
                label: "Undo",
                onClick: () =>
                  undoArchive(
                    fix,
                    fix.source === "ability"
                      ? abilityRef(fix)
                      : { kind: "drafted_fix", proposalId: fix.sourceId },
                    before,
                  ),
              },
            }
          : {
              title: "Fix dismissed",
              description: "Later readings won't draft this change again.",
            },
      );
      router.refresh();
    });
  };

  /** Undo of an archive: the fix is put back, and its row returns. */
  const undoArchive = (fix: Fix, ref: FixRef, before: Acted | null) => {
    startTransition(async () => {
      const outcome = await settle(() => setFixArchivedAction(model.projectId, ref, false));
      if (!outcome.ok) {
        toast({
          title: "Couldn't unarchive the fix",
          description: outcome.message,
          tone: "danger",
        });
        return;
      }
      mark(fix.id, before);
      router.refresh();
    });
  };

  /**
   * A session issue's fix, decided: dismissed, or its change marked as made.
   * Either way it leaves the list at once and the stored issue keeps the
   * decision, so a later reading does not bring it back.
   */
  const decideSessionFix = (fix: Fix, decision: "dismissed" | "applied") => {
    const before = acted.get(fix.id) ?? null;
    const ids = [
      fix.sourceId,
      ...fix.aliases.flatMap((alias) =>
        alias.startsWith("session:") ? [alias.slice("session:".length)] : [],
      ),
    ];
    setBusyRow(fix.id, true);
    if (current?.id === fix.id) peek.close();
    mark(fix.id, "dismissed");
    startTransition(async () => {
      const outcome = await settle(() =>
        decideSessionIssueFixAction(model.projectId, ids, decision),
      );
      setBusyRow(fix.id, false);
      if (!outcome.ok) {
        mark(fix.id, before);
        toast({
          title:
            decision === "applied"
              ? "Couldn't mark the fix as applied"
              : "Couldn't dismiss the fix",
          description: outcome.message,
          tone: "danger",
        });
        return;
      }
      toast(
        decision === "applied"
          ? {
              title: "Fix marked as applied",
              description:
                "It moved to Applied, where later readings say how often the issue happens since.",
            }
          : archive
            ? {
                title: "Fix archived",
                description: "Find it under Archived to unarchive it.",
                action: {
                  label: "Undo",
                  onClick: () => undoArchive(fix, { kind: "session_fix", issueIds: ids }, before),
                },
              }
            : {
                title: "Fix dismissed",
                description: "Later readings won't bring this issue's fix back.",
              },
      );
      router.refresh();
    });
  };

  /** An applied session fix, reopened: the change was not made after all, or did not hold. Its issue is open again. */
  const reopenSessionFix = (fix: Fix) => {
    const before = acted.get(fix.id) ?? null;
    setBusyRow(fix.id, true);
    if (current?.id === fix.id) peek.close();
    mark(fix.id, "reverted");
    startTransition(async () => {
      const outcome = await settle(() =>
        reopenSessionIssueFixAction(model.projectId, [fix.sourceId]),
      );
      setBusyRow(fix.id, false);
      if (!outcome.ok) {
        mark(fix.id, before);
        toast({ title: "Couldn't reopen the fix", description: outcome.message, tone: "danger" });
        return;
      }
      toast({
        title: "Fix reopened",
        description: "Its issue is open again, and its fix is back in the list.",
      });
      router.refresh();
    });
  };

  /**
   * `sessionIssues`: how a row archives its fix, as its Panel does; null where it cannot. A session
   * issue's fix is archived while it is open, a drafted change here (a rewrite on Quality).
   */
  const archiveOf = (fix: Fix): (() => void) | null => {
    if (!archive || !fix.actions.dismiss) return null;
    if (fix.source === "session") {
      return fix.status === "applied" ? null : () => decideSessionFix(fix, "dismissed");
    }
    return fix.source === "craft" || fix.source === "ability" ? () => dismiss(fix) : null;
  };

  /** The row's action, and beside it the archive box where the fix can be archived. */
  const rowActions = (fix: Fix) => {
    const onArchive = archiveOf(fix);
    return (
      <span className="flex items-center justify-end gap-1">
        {rowAction(fix)}
        {onArchive ? (
          <ArchiveButton
            data-fix-row-archive=""
            disabled={busy.has(fix.id)}
            onClick={(event) => {
              // The row opens the fix's Panel: archiving from the row does not open it too.
              event.stopPropagation();
              onArchive();
            }}
          />
        ) : null}
      </span>
    );
  };

  /** The one action a row shows: the same for every row of its table. */
  const rowAction = (fix: Fix) => {
    if (fix.group === "descriptions") {
      return (
        <Link
          href={fix.actions.descriptionHref ?? descriptionHref(model.projectId)}
          prefetch={false}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          {ROW_ACTION.descriptions}
          <ArrowUpRight aria-hidden className="size-3.5" />
        </Link>
      );
    }
    // Proven fixes: the instructions are copied from the fix's Panel, where they are shown.
    return fix.actions.copy && !model.provenOnly ? (
      <CopyChangeButton
        text={fix.actions.copy.text}
        label={ROW_ACTION[fix.group]}
        size="sm"
        variant="ghost"
      />
    ) : null;
  };

  /** The Panel's actions: the row's, as the primary one, Mark as shipped, and Dismiss where the fix can be dismissed. An applied fix has no ship button: it already shows on Ship. */
  const panelActions = (fix: Fix): ReactNode => {
    // A session issue's fix marked applied: when, and the way back.
    if (fix.status === "applied" && fix.source === "session") {
      return (
        <>
          {fix.appliedAt ? (
            <span className="text-ui text-fg-muted">
              Marked applied{" "}
              <time dateTime={fix.appliedAt} title={formatTimestamp(fix.appliedAt)}>
                {relativeTimeLabel(new Date(fix.appliedAt), at)}
              </time>
            </span>
          ) : null}
          {fix.actions.reopen ? (
            <Button
              size="md"
              variant="secondary"
              disabled={busy.has(fix.id)}
              onClick={() => reopenSessionFix(fix)}
            >
              Reopen
            </Button>
          ) : null}
        </>
      );
    }
    // Shipped: its Shipped section says where, and its measurement what it changed.
    if (fix.status === "applied" && fix.source === "ability") return null;
    if (fix.status === "applied") {
      return (
        <>
          {fix.appliedAt ? (
            <span className="text-ui text-fg-muted">
              Applied{" "}
              <time dateTime={fix.appliedAt} title={formatTimestamp(fix.appliedAt)}>
                {relativeTimeLabel(new Date(fix.appliedAt), at)}
              </time>
            </span>
          ) : null}
          <Link
            href={fix.actions.descriptionHref ?? descriptionHref(model.projectId)}
            className={buttonVariants({ variant: "secondary", size: "md" })}
          >
            Open on Quality
            <ArrowUpRight aria-hidden className="size-3.5" />
          </Link>
        </>
      );
    }
    // A session issue's fix: the prompt, then the two decisions its stored issue keeps. Proven
    // fixes show the instructions in the Panel, with their own copy button.
    if (fix.source === "session") {
      return (
        <>
          {fix.actions.copy && !model.provenOnly ? (
            <CopyChangeButton
              text={fix.actions.copy.text}
              label={ROW_ACTION[fix.group]}
              size="md"
              variant="primary"
            />
          ) : null}
          {fix.actions.markApplied ? (
            <Button
              size="md"
              variant="secondary"
              disabled={busy.has(fix.id)}
              onClick={() => decideSessionFix(fix, "applied")}
            >
              Mark applied
            </Button>
          ) : null}
          {fix.actions.dismiss ? (
            archive ? (
              <ArchiveButton
                size="icon"
                disabled={busy.has(fix.id)}
                onClick={() => decideSessionFix(fix, "dismissed")}
              />
            ) : (
              <Button
                size="md"
                variant="ghost"
                disabled={busy.has(fix.id)}
                onClick={() => decideSessionFix(fix, "dismissed")}
              >
                Dismiss
              </Button>
            )
          ) : null}
        </>
      );
    }
    // A rewrite is dismissed where it is applied, on Quality; a drafted change here.
    const dismissable =
      fix.actions.dismiss && (fix.source === "craft" || (fix.source === "ability" && archive));
    const shipButton = (
      <MarkShippedButton projectId={model.projectId} fix={fix} shipped={shippedFor(shipped, fix)} />
    );
    const dismissButton = !dismissable ? null : archive ? (
      <ArchiveButton size="icon" disabled={busy.has(fix.id)} onClick={() => dismiss(fix)} />
    ) : (
      <Button size="md" variant="ghost" disabled={busy.has(fix.id)} onClick={() => dismiss(fix)}>
        Dismiss
      </Button>
    );
    if (fix.group === "descriptions") {
      return (
        <>
          <Link
            href={fix.actions.descriptionHref ?? descriptionHref(model.projectId)}
            className={buttonVariants({ variant: "primary", size: "md" })}
          >
            {ROW_ACTION.descriptions}
            <ArrowUpRight aria-hidden className="size-3.5" />
          </Link>
          {shipButton}
          {dismissButton}
        </>
      );
    }
    return (
      <>
        {fix.actions.copy && !model.provenOnly ? (
          <CopyChangeButton
            text={fix.actions.copy.text}
            label={ROW_ACTION[fix.group]}
            size="md"
            variant="primary"
          />
        ) : null}
        {shipButton}
        {dismissButton}
      </>
    );
  };

  const onFilter = (param: keyof FixFilters, value: string) => setFilters({ [param]: value });
  /** The pins under a row's title; `title` is the text the row shows, so a tool it names is not pinned again. */
  const pins = (fix: Fix, title: string = fix.title) => (
    <AffectsPins
      subject={fix.subject}
      title={title}
      hrefFor={(param, value) => hrefWith({ [param]: value })}
      onFilter={onFilter}
    />
  );
  const proven = model.provenOnly === true;
  // The eval column shows only when a listed fix has a badge.
  const anyEval = evalBadges !== null && open.some((fix) => evalBadges[fix.id] !== undefined);
  // The Fix column takes the room left and truncates inside it. Narrower than lg the problem, and
  // narrower than md the effect, move under the title: a phone keeps one readable column.
  const columns = (withEffect: boolean): readonly Column<Fix>[] => [
    {
      id: "fix",
      header: "Fix",
      className: "w-full max-w-0",
      cell: (fix) => (
        <span className="flex min-w-0 items-start gap-2.5 py-2" data-fix-group={fix.group}>
          <KindIcon fix={fix} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-3">
              {/* Narrower than lg a title may take two lines before it is cut. */}
              <FixTitle
                fix={fix}
                className="min-w-0 truncate font-medium text-fg max-lg:line-clamp-2 max-lg:whitespace-normal"
              />
              <ShippedMark shipped={shippedFor(shipped, fix)} />
              {requests ? <FixStageChip view={requests[fix.id]} /> : null}
            </span>
            <span className="flex min-w-0">{pins(fix)}</span>
            <NarrowReadings fix={fix} withEffect={withEffect} icons={proven} measures={measures} />
          </span>
        </span>
      ),
    },
    {
      id: "problem",
      header: "Problem",
      hiddenBelow: "lg",
      className: "w-80 max-w-80 min-w-64",
      cell: (fix) => <ProblemValue fix={fix} className="pr-4" />,
    },
    ...(withEffect
      ? [
          {
            id: "effect",
            header: "Measured effect",
            hiddenBelow: "md",
            className: "min-w-44 whitespace-nowrap",
            cell: (fix) => <MeasuredEffectValue fix={fix} icons={proven} measures={measures} />,
          } satisfies Column<Fix>,
        ]
      : []),
    ...(evalBadges && anyEval
      ? [
          {
            id: "eval",
            header: "Eval",
            hiddenBelow: "lg",
            className: "whitespace-nowrap",
            cell: (fix) => (
              <EvalBadgeValue badge={evalBadges[fix.id]} href={evalHref(model.projectId, fix.id)} />
            ),
          } satisfies Column<Fix>,
        ]
      : []),
    {
      id: "evidence",
      header: "Evidence",
      hiddenBelow: "sm",
      className: "relative w-32 min-w-32",
      cell: (fix) => (
        <>
          <EvidenceBar evidence={fix.evidence} />
          {/* The row's action waits for the pointer or the keyboard, over the quiet cell. On touch the row opens the Panel, where the same action leads. */}
          <span
            className="absolute inset-y-px right-1 flex items-center bg-hover pl-4 opacity-0 transition-opacity duration-120 focus-within:opacity-100 pointer-coarse:hidden [tr:hover_&]:opacity-100 [tr[data-selected]_&]:bg-selected"
            data-fix-row-action=""
          >
            {rowActions(fix)}
          </span>
        </>
      ),
    },
  ];

  /** An applied fix's row: what was counted before, what since, and what that says. */
  const measuredOf = (fix: Fix) =>
    fix.detail.source === "session" ? (fix.detail.measured ?? null) : null;
  const rate = (side: { times: number; days: number; perWeek: number } | null) =>
    side ? (
      <span
        className="text-fg tabular-nums"
        title={`${Math.round(side.times).toLocaleString("en-US")} in ${Math.round(Math.max(side.days, 1))} days`}
      >
        {weekly(side.perWeek)} a week
      </span>
    ) : (
      <span className="text-fg-faint">Not read yet</span>
    );
  const measuredColumns: readonly Column<Fix>[] = [
    {
      id: "fix",
      header: "Fix",
      className: "max-w-0 max-xl:w-full xl:min-w-72",
      cell: (fix) => (
        <span className="flex min-w-0 flex-col gap-1.5 max-xl:py-2">
          <FixTitleCell fix={rowTitle(fix, proven)} />
          {proven ? null : (
            <span className="flex min-w-0 pl-6.5 xl:hidden">
              {pins(fix, rowTitle(fix, proven).short)}
            </span>
          )}
        </span>
      ),
    },
    ...(proven
      ? []
      : [
          {
            id: "affects",
            header: "Affects",
            className: "w-full max-w-0 max-xl:hidden",
            headerClassName: "max-xl:hidden",
            cell: (fix) => pins(fix, rowTitle(fix, proven).short),
          } satisfies Column<Fix>,
        ]),
    // A fix with a target shows its own number before and since; the rest, how often the issue happens a week.
    {
      id: "before",
      header: "Before",
      hiddenBelow: "sm",
      className: "min-w-28 whitespace-nowrap",
      cell: (fix) => measuredOf(fix)?.target?.before ?? rate(measuredOf(fix)?.before ?? null),
    },
    {
      id: "since",
      header: "Since applied",
      hiddenBelow: "sm",
      className: "min-w-28 whitespace-nowrap",
      cell: (fix) => {
        const target = measuredOf(fix)?.target;
        return target
          ? (target.since ?? <span className="text-fg-faint">Not read yet</span>)
          : rate(measuredOf(fix)?.since ?? null);
      },
    },
    {
      id: "result",
      header: "Result",
      className: "min-w-44 whitespace-nowrap",
      cell: (fix) => {
        const result = measuredOf(fix);
        return result ? (
          <span data-fix-verdict={result.verdict}>
            <StatusDot tone={VERDICT_TONE[result.verdict]} label={result.label} />
          </span>
        ) : null;
      },
    },
  ];

  const filtered = hasFilters(filters);
  const total = lists.open.length;
  const pendingRewrites = lists.open.some((fix) => fix.source === "rewrite");
  const table = (caption: string, rows: Fix[], withEffect: boolean) => (
    <DataTable
      caption={caption}
      columns={columns(withEffect)}
      rows={rows}
      rowKey={(fix) => fix.id}
      selectedKey={current?.id ?? null}
      onRowOpen={(fix) => openRow(fix.id)}
    />
  );
  const showingRequest = showing && requests ? requests[showing.id] : undefined;
  // RTL-2306: with the switch on, the panel of an open fix is example first.
  const showingReview =
    showing && review && showing.status === "open"
      ? {
          face: review.faces[showing.id] ?? null,
          example: review.examples[showing.id] ?? null,
          stage: showingRequest ?? null,
        }
      : null;
  return (
    <>
      {/* RTL-2302: a card's "Review fix" whose fix changed or left the list. */}
      {requests && peek.id && !current ? <MissingFixNotice /> : null}
      <Filters
        model={model}
        lists={lists}
        filters={filters}
        setFilters={setFilters}
        releases={releases}
        shown={open.length}
        total={total}
      />
      {open.length === 0 ? (
        <div className="rounded-lg border border-line bg-raised">
          {filtered ? (
            <EmptyState
              icon={SearchX}
              title="No fixes match"
              description="Clear the filters to see every fix."
              action={
                <Button variant="secondary" onClick={() => setFilters(NO_FILTERS)}>
                  Clear filters
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={CircleCheck}
              title="Nothing left to fix"
              description="New fixes appear after the next reading of your agent's runs."
            />
          )}
        </div>
      ) : (
        <>
          {tested.length > 0 ? (
            <div id="fixes-tested" className="scroll-mt-6" data-fix-test="tested">
              <Section
                title={<Counted label="Tested" count={tested.length} />}
                description={proven ? PROVEN_LINE : undefined}
              >
                {table("Tested fixes, biggest effect first", tested, true)}
              </Section>
            </div>
          ) : null}
          {untested.length > 0 ? (
            <div id="fixes-untested" className="scroll-mt-6" data-fix-test="untested">
              <Section
                title={<Counted label="Not tested yet" count={untested.length} />}
                description={proven ? PROVEN_LINE : undefined}
              >
                {/* Nothing measured them: no effect column to fill. */}
                {table("Fixes not tested yet, biggest effect first", untested, false)}
              </Section>
            </div>
          ) : null}
        </>
      )}
      <QueueFooter
        applied={applied.length}
        appliedHref={descriptionHref(model.projectId)}
        caveat={pendingRewrites && model.overridesAdopted !== true}
      />
      {measured.length > 0 ? (
        <div id="fixes-applied" className="scroll-mt-6" data-fix-measured={measured.length}>
          <Section
            title={
              <span className="inline-flex items-center gap-2">
                <CircleCheck aria-hidden strokeWidth={1.5} className="size-4 text-fg-muted" />
                Applied
                <span className="font-normal text-fg-subtle tabular-nums">{measured.length}</span>
              </span>
            }
            description="Fixes you marked applied. Each reading counts how often the issue happens since."
          >
            <DataTable
              caption="Applied fixes, newest first"
              columns={measuredColumns}
              rows={measured}
              rowKey={(fix) => fix.id}
              selectedKey={current?.id ?? null}
              onRowOpen={(fix) => openRow(fix.id)}
            />
          </Section>
        </div>
      ) : null}
      <Panel
        // Proven fixes (`sessionIssues`): a click on the page outside the Panel closes it.
        closeOnOutsideClick={model.provenOnly === true}
        open={current !== null}
        onOpenChange={(next) => {
          if (!next) peek.close();
        }}
        title={showing?.short ?? ""}
        subtitle={showing ? subtitleOf(showing, shippedFor(shipped, showing)) : undefined}
        onPrevious={() => step(-1)}
        onNext={() => step(1)}
      >
        {showing ? (
          <FixDetail
            key={showing.id}
            fix={showing}
            review={showingReview}
            request={
              showingRequest ? (
                <FixRequestBlock
                  projectId={model.projectId}
                  view={showingRequest}
                  part={showingReview ? "decision" : "all"}
                  handoff={handoffOf(showing, model.projectId)}
                  publish={publishTargetOf(showing)}
                />
              ) : null
            }
            history={
              showingRequest && showingReview ? (
                <FixRequestBlock
                  projectId={model.projectId}
                  view={showingRequest}
                  part="history"
                  handoff={handoffOf(showing, model.projectId)}
                />
              ) : null
            }
            test={
              requests && showing.detail.source === "prompt" ? (
                <FixTestBlock
                  projectId={model.projectId}
                  fixId={showing.id}
                  test={showingRequest?.test ?? null}
                />
              ) : null
            }
            actions={panelActions(showing)}
            projectId={model.projectId}
            proven={model.provenOnly}
            shipped={shippedFor(shipped, showing)}
            gate={
              evalBadges ? (
                <>
                  {taskSimulations &&
                  showing.source !== "hallucination" &&
                  showing.subject.tasks.length > 0 ? (
                    <div className="flex flex-col gap-2 py-3">
                      <p className="text-sm font-semibold text-fg">Task simulations</p>
                      {showing.subject.tasks.map((task) => (
                        <Link
                          key={task.id}
                          href={`/project/${encodeURIComponent(model.projectId)}/tasks/${encodeURIComponent(task.id)}/simulations/${encodeURIComponent(showing.id)}`}
                          className="rounded-md text-ui text-fg-muted outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
                        >
                          Simulate on {task.label}
                        </Link>
                      ))}
                    </div>
                  ) : null}
                  <EvalGateSection
                    projectId={model.projectId}
                    fixId={showing.id}
                    badge={evalBadges[showing.id]}
                    blocked={
                      // Their change is drafted when a simulation is asked for.
                      showing.kind === "rewrite" ||
                      showing.kind === "tell-apart" ||
                      showing.source === "ability"
                        ? null
                        : nothingToSimulate(showing.kind, changeOf(showing))
                    }
                  />
                </>
              ) : null
            }
          />
        ) : null}
      </Panel>
    </>
  );
}

/** A section's heading and how many rows are under it. */
function Counted({ label, count }: { label: string; count: number }) {
  return (
    <>
      {label} <span className="ml-1 font-normal text-fg-subtle tabular-nums">{count}</span>
    </>
  );
}

/** The kind's mark, at the title's first line. */
function KindIcon({ fix }: { fix: Pick<Fix, "kind"> }) {
  const Icon = FIX_KIND_ICONS[fix.kind];
  return <Icon aria-hidden strokeWidth={1.5} className="mt-0.5 size-4 shrink-0 text-fg-subtle" />;
}

/**
 * Below lg the problem, and below md the measured effect, sit under the title, so a phone reads
 * the whole row in its one column. Nothing shows for a reading the fix does not have.
 */
function NarrowReadings({
  fix,
  withEffect,
  icons,
  measures,
}: {
  fix: Fix;
  withEffect: boolean;
  icons: boolean;
  measures: TestMeasures;
}) {
  const problem = problemFigure(fix);
  const effect = withEffect && isTested(fix, measures);
  if (!problem && !effect && !fix.evidence) return null;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 lg:hidden">
      {problem ? (
        <span className="min-w-0 truncate text-fg-subtle">
          {problem.caption}{" "}
          <span className="font-medium text-fg tabular-nums">{problem.display}</span>
        </span>
      ) : null}
      {effect ? (
        <span className="md:hidden">
          <MeasuredEffectValue fix={fix} icons={icons} measures={measures} />
        </span>
      ) : null}
      {/* Below sm the Evidence column is gone too. */}
      <span className="sm:hidden">
        <EvidenceBar evidence={fix.evidence} />
      </span>
    </span>
  );
}

/** Under the tables: where the applied rewrites are, and whether a rewrite reaches the agent yet. */
function QueueFooter({
  applied,
  appliedHref,
  caveat,
}: {
  applied: number;
  appliedHref: string;
  caveat: boolean;
}) {
  if (applied === 0 && !caveat) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-fg-subtle">
      {caveat ? (
        // Said in full beside the rewrite in its panel.
        <span data-caveat="runtime">
          <StatusDot
            tone="warning"
            label="Description rewrites may not reach your agent yet"
            className="text-xs"
          />
        </span>
      ) : null}
      {applied > 0 ? (
        <Link
          href={appliedHref}
          className="ml-auto inline-flex items-center gap-1 rounded-md tabular-nums outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
        >
          {applied} applied {applied === 1 ? "rewrite" : "rewrites"} on Quality
          <ArrowUpRight aria-hidden className="size-3" />
        </Link>
      ) : null}
    </div>
  );
}

function subtitleOf(fix: Fix, shipped: FixShipped | null): string {
  return [
    FIX_GROUP_TITLES[fix.group],
    fix.kindLabel,
    fix.status === "applied" ? "Applied" : null,
    shipped ? shippedLabel(shipped) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Proven fixes (`sessionIssues`): with no pins beside it, the row's title names the tools itself. */
function rowTitle(fix: Fix, named: boolean): Pick<Fix, "kind" | "short"> {
  return named ? { kind: fix.kind, short: fix.title } : fix;
}

/** "Shipped in v2.5.0" beside the title once `mark_fix_shipped` recorded it (RC-72). */
function ShippedMark({ shipped }: { shipped: FixShipped | null }) {
  if (!shipped) return null;
  return (
    <span className="min-w-0 shrink-[2] truncate" data-fix-shipped={shipped.version}>
      <StatusDot tone="success" label={shippedLabel(shipped)} className="text-xs" />
    </span>
  );
}

/** The brand's 5 by 5 pixel diamond: a person decides (DESIGN.md, Brand). */
const DECIDE_PIXELS = ["..#..", ".###.", "#####", ".###.", "..#.."];

/** The pixel mark beside the count, in the accent: 10 px, so each pixel is a whole one. */
function DecideMark() {
  return (
    <svg
      aria-hidden="true"
      width={10}
      height={10}
      viewBox="0 0 5 5"
      fill="currentColor"
      shapeRendering="crispEdges"
      className="shrink-0 text-accent-glyph"
      data-fix-mark=""
    >
      {DECIDE_PIXELS.flatMap((row, y) =>
        [...row].map((cell, x) =>
          cell === "#" ? <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" /> : null,
        ),
      )}
    </svg>
  );
}

/** Each filter menu, as wide as what it says. */
const FILTER_SELECT = "w-auto min-w-0 max-w-52";

/**
 * The queue's head: how many fixes wait, as the page's one big figure, then kind, task, tool and
 * release as compact menus, and an intent as a chip.
 */
function Filters({
  model,
  lists,
  filters,
  setFilters,
  releases,
  shown,
  total,
}: {
  model: FixesModel;
  lists: { open: Fix[]; applied: Fix[] };
  filters: FixFilters;
  setFilters: (changes: Partial<Record<keyof FixFilters, string | null>>) => void;
  releases: readonly ReleaseMark[];
  shown: number;
  total: number;
}) {
  const options = filterOptions(
    [...lists.open, ...lists.applied, ...model.open, ...model.applied],
    filters,
  );
  const menus = [
    { param: "kind", label: "Kind of fix", all: "All kinds", options: options.kinds },
    { param: "task", label: "Task", all: "All tasks", options: options.tasks },
    { param: "tool", label: "Tool", all: "All tools", options: options.tools },
  ] as const;
  const releaseChoices = releaseOptions(releases);
  // A release the project does not have filters nothing, so the list reads "All releases".
  const picked = parseReleaseFilter(filters.release);
  const release =
    picked && releaseChoices.some((option) => option.value === picked.release) ? picked : null;
  const noun = total === 1 ? "fix" : "fixes";
  return (
    <FilterBar
      className="gap-x-3 gap-y-3 max-sm:[&>div]:ml-0"
      search={
        <p className="inline-flex items-center gap-2.5 text-ui text-fg-muted" data-fix-count="">
          <DecideMark />
          <span className="flex items-baseline gap-2">
            <span className="numeral text-fg">{hasFilters(filters) ? shown : total}</span>
            <span className="tabular-nums">
              {hasFilters(filters) ? `of ${total} ${noun} to review` : `${noun} to review`}
            </span>
          </span>
        </p>
      }
      end={
        <span className="flex flex-wrap items-center justify-end gap-2">
          {filters.topic ? (
            <FilterChip
              field="Intent"
              value={options.intents.get(filters.topic) ?? filters.topic}
              onRemove={() => setFilters({ topic: null })}
            />
          ) : null}
          {menus.map(({ param, label, all, options: choices }) =>
            choices.length > 0 ? (
              <Select
                key={param}
                aria-label={label}
                options={[{ value: ALL, label: all }, ...choices]}
                value={filters[param] ?? ALL}
                onValueChange={(value) => setFilters({ [param]: value === ALL ? null : value })}
                className={FILTER_SELECT}
              />
            ) : null,
          )}
          {releaseChoices.length > 0 ? (
            <Select
              aria-label="Release"
              options={[{ value: ALL, label: "All releases" }, ...releaseChoices]}
              value={release?.release ?? ALL}
              onValueChange={(value) =>
                setFilters({ release: pickRelease(filters.release, value === ALL ? null : value) })
              }
              className={FILTER_SELECT}
            />
          ) : null}
          {release ? (
            <SegmentedControl
              label="Before, during or after the release"
              options={RELEASE_SIDES}
              value={release.side}
              onValueChange={(side: ReleaseSide) =>
                setFilters({ release: pickSide(filters.release, side) })
              }
            />
          ) : null}
        </span>
      }
    />
  );
}
