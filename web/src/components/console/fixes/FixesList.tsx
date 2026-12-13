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
import { formatTimestamp } from "@/lib/synthesis/traces/format";
import { changeOf } from "@/lib/views/eval-gate/change";
import { nothingToSimulate } from "@/lib/views/eval-gate/method";
import type { EvalBadge } from "@/lib/views/eval-gate/types";
import { evalHref } from "@/lib/views/eval-gate/view";
import { type Acted, withActed } from "@/lib/views/fixes/acted";
import type { FixRef } from "@/lib/views/fixes/archive";
import { FIX_GROUP_TITLES, type FixGroup } from "@/lib/views/fixes/groups";
import { descriptionHref, type FixFilters, hasFilters, NO_FILTERS } from "@/lib/views/fixes/href";
import { FIX_KIND_LABELS, FIX_KINDS, type FixKind } from "@/lib/views/fixes/kinds";
import {
  MEASURED_GROUP_TITLES,
  type MeasuredGroup,
  measuredSections,
} from "@/lib/views/fixes/measured";
import {
  parseReleaseFilter,
  pickRelease,
  pickSide,
  type ReleaseMark,
  type ReleaseSide,
  releaseOptions,
} from "@/lib/views/fixes/release";
import { filterFixes, findFix } from "@/lib/views/fixes/select";
import { type FixVerdict, weekly } from "@/lib/views/fixes/session-effect";
import { type FixShipped, shippedFor, shippedLabel } from "@/lib/views/fixes/shipped";
import type { Fix, FixesModel } from "@/lib/views/fixes/types";
import { relativeTimeLabel } from "@/lib/views/intents/adaptive-view";
import { settle } from "@/lib/views/quality/suggestions";
import { CopyChangeButton } from "./CopyChangeButton";
import { EffectValue, EvidenceValue, FixTitle, ProblemFigure, ProblemValue } from "./FixCells";
import { FixDetail } from "./FixDetail";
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
  tools: "Copy prompt",
  skills: "Copy prompt",
  ranking: "Copy prompt",
};

/**
 * The fixes (DESIGN.md, Lists; Gian's proposal): a count line, then tested
 * fixes above untested ones, in two tables (`measuredSections`). A row opens
 * the Panel, where the actions are. Filters (kind, task and release as menus,
 * tool and intent as chips) and the open fix (`?peek=`) live in the URL.
 */
export function FixesList({
  model,
  now,
  evalBadges = null,
  shipped = null,
  taskSimulations = false,
  archive = false,
  releases = [],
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
}) {
  const router = useRouter();
  const peek = usePeek();
  const [filters, setFilters] = useFixFilters();
  const [, startTransition] = useTransition();
  // What was done here and not yet read again; a new read (after Put back, too) says it all.
  const [acted, setActed] = useUntilRead<ReadonlyMap<string, Acted>>(model, () => new Map());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [lastId, setLastId] = useState<string | null>(null);
  const at = useMemo(() => new Date(now), [now]);

  const lists = useMemo(() => withActed(model, acted, new Date().toISOString()), [model, acted]);
  const open = filterFixes(lists.open, filters, releases);
  const applied = filterFixes(lists.applied, filters, releases);
  const tested = measuredSections(open);
  // Session issues' fixes marked applied, each measured; one just reopened leaves until the list is read again.
  const measured = filterFixes(
    (model.measured ?? []).filter((fix) => !acted.has(fix.id)),
    filters,
  );
  const ordered = [...tested.flatMap((section) => section.fixes), ...measured];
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

  /** Dismiss a drafted change: the row leaves at once and comes back, with the reason, if the server says no. */
  const dismiss = (fix: Fix) => {
    const before = acted.get(fix.id) ?? null;
    setBusyRow(fix.id, true);
    // Its panel closes with it rather than waiting on a fix that is gone.
    if (current?.id === fix.id) peek.close();
    mark(fix.id, "dismissed");
    startTransition(async () => {
      const outcome = await settle(() => dismissDraftedFixAction(model.projectId, fix.sourceId));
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
                  undoArchive(fix, { kind: "drafted_fix", proposalId: fix.sourceId }, before),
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
    const dismissable = fix.actions.dismiss && fix.source === "craft";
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

  const filtered = hasFilters(filters);
  const total = lists.open.length;
  const pendingRewrites = lists.open.some((fix) => fix.source === "rewrite");
  const filterBar = (
    <Filters
      model={model}
      lists={lists}
      filters={filters}
      setFilters={setFilters}
      releases={releases}
    />
  );
  const nothing = (
    <div className="rounded-lg border border-line">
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
  );
  const proven = model.provenOnly === true;
  const panel = (
    <Panel
      // Proven fixes (`sessionIssues`): a click on the page outside the Panel closes it.
      closeOnOutsideClick={proven}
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
          actions={panelActions(showing)}
          projectId={model.projectId}
          proven={model.provenOnly}
          shipped={shippedFor(shipped, showing)}
          gate={
            evalBadges ? (
              <>
                {taskSimulations && showing.subject.tasks.length > 0 ? (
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
                    showing.kind === "rewrite" || showing.kind === "tell-apart"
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
  );

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3" data-fixes-count="">
        <p className="flex items-baseline gap-2">
          <span className="text-2xl font-semibold tracking-tight text-fg tabular-nums">
            {filtered ? `${open.length} of ${total}` : total}
          </span>
          <span className="text-ui text-fg-muted">
            {total === 1 ? "fix to review" : "fixes to review"}
          </span>
        </p>
        <span className="flex items-center gap-3">
          <DescriptionsAside
            applied={applied.length}
            appliedHref={descriptionHref(model.projectId)}
            caveat={pendingRewrites && model.overridesAdopted !== true}
          />
        </span>
        <div className="min-w-0 sm:ml-auto">{filterBar}</div>
      </div>
      {tested.length === 0
        ? nothing
        : tested.map(({ group, fixes }) => (
            <div key={group} data-fix-tested={group}>
              <Section
                title={
                  <span className="inline-flex items-center gap-2">
                    {MEASURED_GROUP_TITLES[group]}
                    <span className="font-normal text-fg-subtle tabular-nums">{fixes.length}</span>
                  </span>
                }
              >
                <DataTable
                  caption={MEASURED_GROUP_TITLES[group]}
                  columns={measuredColumns(group, evalBadges, model.projectId, proven)}
                  rows={fixes}
                  rowKey={(fix) => fix.id}
                  selectedKey={current?.id ?? null}
                  onRowOpen={(fix) => openRow(fix.id)}
                />
              </Section>
            </div>
          ))}
      {measured.length > 0 ? (
        <div id="fixes-applied" className="scroll-mt-6" data-fix-measured={measured.length}>
          <Section
            title={
              <span className="inline-flex items-center gap-2">
                Applied
                <span className="font-normal text-fg-subtle tabular-nums">{measured.length}</span>
              </span>
            }
            description="Fixes you marked applied. Each reading counts how often the issue happens since."
          >
            <DataTable
              caption="Applied fixes, newest first"
              columns={APPLIED_COLUMNS}
              rows={measured}
              rowKey={(fix) => fix.id}
              selectedKey={current?.id ?? null}
              onRowOpen={(fix) => openRow(fix.id)}
            />
          </Section>
        </div>
      ) : null}
      {panel}
    </>
  );
}

/**
 * A tested table reads Fix, Problem, Measured effect and
 * Evidence; an untested one leaves the effect out. The title wraps and is
 * never cut, so the tool names read in full; the row opens the Panel, where
 * the actions are.
 */
function measuredColumns(
  group: MeasuredGroup,
  evalBadges: Readonly<Record<string, EvalBadge>> | null,
  projectId: string,
  /** Proven fixes (`sessionIssues`): each effect figure behind its measure's icon. */
  proven: boolean,
): readonly Column<Fix>[] {
  return [
    {
      id: "fix",
      header: "Fix",
      // max-w-0 lets the title wrap in the room left; from sm the min-width keeps it wide.
      className: "w-full max-w-0 py-2.5 whitespace-normal sm:min-w-80",
      cell: (fix) => (
        <span className="flex flex-col gap-1">
          <FixTitle fix={fix} />
          {group === "tested" ? (
            <span className="pl-6.5 text-xs sm:hidden">
              <EffectValue effect={fix.effect} gain={fix.gain} icons={proven} />
            </span>
          ) : null}
        </span>
      ),
    },
    {
      id: "problem",
      header: "Problem",
      hiddenBelow: "md",
      className: "min-w-52 max-w-72",
      cell: (fix) => <ProblemValue fix={fix} />,
    },
    {
      id: "figure",
      header: <span className="sr-only">Problem size</span>,
      hiddenBelow: "md",
      align: "right",
      className: "min-w-16",
      cell: (fix) => <ProblemFigure fix={fix} />,
    },
    ...(group === "tested"
      ? [
          {
            id: "effect",
            header: "Measured effect",
            hiddenBelow: "sm",
            className: "min-w-48",
            cell: (fix) => <EffectValue effect={fix.effect} gain={fix.gain} icons={proven} />,
          } satisfies Column<Fix>,
        ]
      : []),
    {
      id: "evidence",
      header: "Evidence",
      hiddenBelow: "lg",
      className: "min-w-24",
      cell: (fix) => <EvidenceValue evidence={fix.evidence} />,
    },
    {
      id: "evidence",
      header: "Evidence",
      hiddenBelow: "lg",
      className: "min-w-24",
      cell: (fix) => <EvidenceValue evidence={fix.evidence} />,
    },
    ...(evalBadges
      ? [
          {
            id: "eval",
            header: "Eval",
            hiddenBelow: "lg",
            className: "min-w-40",
            cell: (fix) => (
              <EvalBadgeValue badge={evalBadges[fix.id]} href={evalHref(projectId, fix.id)} />
            ),
          } satisfies Column<Fix>,
        ]
      : []),
  ];
}

/** An applied session fix's measure (`sessionIssues`); null for any other fix. */
function measuredOf(fix: Fix) {
  return fix.detail.source === "session" ? (fix.detail.measured ?? null) : null;
}

/** How often the issue happens a week, with the count and the days in its title. */
function rate(side: { times: number; days: number; perWeek: number } | null): ReactNode {
  return side ? (
    <span
      className="text-fg tabular-nums"
      title={`${Math.round(side.times).toLocaleString("en-US")} in ${Math.round(Math.max(side.days, 1))} days`}
    >
      {weekly(side.perWeek)} a week
    </span>
  ) : (
    <span className="text-fg-faint">Not read yet</span>
  );
}

/**
 * The Applied table (`sessionIssues`): what was counted before, what since, and what that says. A
 * fix with a target shows its own number before and since; the rest, how often the issue happens
 * a week.
 */
const APPLIED_COLUMNS: readonly Column<Fix>[] = [
  {
    id: "fix",
    header: "Fix",
    className: "w-full max-w-0 py-2.5 whitespace-normal sm:min-w-80",
    cell: (fix) => <FixTitle fix={fix} />,
  },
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

/** Beside the descriptions' heading: where the applied ones are, and whether a rewrite reaches the agent yet. */
function DescriptionsAside({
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
    <>
      {caveat ? (
        // Said in full beside the rewrite in its panel.
        <span data-caveat="runtime">
          <StatusDot tone="warning" label="May not reach your agent yet" className="text-xs" />
        </span>
      ) : null}
      {applied > 0 ? (
        <Link
          href={appliedHref}
          className="inline-flex items-center gap-1 rounded-md text-xs text-fg-muted tabular-nums outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
        >
          {applied} applied
          <ArrowUpRight aria-hidden className="size-3" />
        </Link>
      ) : null}
    </>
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

/** Kind, task and release as menus, tool and intent as chips. The page's count line says how many. */
function Filters({
  model,
  lists,
  filters,
  setFilters,
  releases,
}: {
  model: FixesModel;
  lists: { open: Fix[]; applied: Fix[] };
  filters: FixFilters;
  setFilters: (changes: Partial<Record<keyof FixFilters, string | null>>) => void;
  releases: readonly ReleaseMark[];
}) {
  const everything = [...lists.open, ...lists.applied, ...model.open, ...model.applied];
  const kinds = FIX_KINDS.filter(
    (kind) => kind === filters.kind || everything.some((fix) => fix.kind === kind),
  );
  const tasks = new Map<string, string>();
  const tools = new Map<string, string>();
  const intents = new Map<string, string>();
  for (const fix of everything) {
    for (const task of fix.subject.tasks) tasks.set(task.id, task.label);
    for (const tool of fix.subject.tools) tools.set(tool.id, tool.label);
    for (const topic of fix.subject.topics) intents.set(topic.id, topic.label);
  }
  if (filters.task && !tasks.has(filters.task)) tasks.set(filters.task, filters.task);
  const taskOptions = [...tasks].sort((a, b) => a[1].localeCompare(b[1]));
  const releaseChoices = releaseOptions(releases);
  // A release the project does not have filters nothing, so the list reads "All releases".
  const picked = parseReleaseFilter(filters.release);
  const release =
    picked && releaseChoices.some((option) => option.value === picked.release) ? picked : null;
  return (
    <FilterBar
      search={
        <Select
          aria-label="Kind of fix"
          options={[
            { value: ALL, label: "All kinds" },
            ...kinds.map((kind: FixKind) => ({ value: kind, label: FIX_KIND_LABELS[kind] })),
          ]}
          value={filters.kind ?? ALL}
          onValueChange={(value) => setFilters({ kind: value === ALL ? null : value })}
          className="w-52"
        />
      }
      chips={
        <>
          {taskOptions.length > 0 ? (
            <Select
              aria-label="Task"
              options={[
                { value: ALL, label: "All tasks" },
                ...taskOptions.map(([id, label]) => ({ value: id, label })),
              ]}
              value={filters.task ?? ALL}
              onValueChange={(value) => setFilters({ task: value === ALL ? null : value })}
              className="w-52"
            />
          ) : null}
          {releaseChoices.length > 0 ? (
            <Select
              aria-label="Release"
              options={[{ value: ALL, label: "All releases" }, ...releaseChoices]}
              value={release?.release ?? ALL}
              onValueChange={(value) =>
                setFilters({ release: pickRelease(filters.release, value === ALL ? null : value) })
              }
              className="w-44"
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
          {filters.tool ? (
            <FilterChip
              field="Tool"
              value={
                <span className="font-mono text-xs">{tools.get(filters.tool) ?? filters.tool}</span>
              }
              onRemove={() => setFilters({ tool: null })}
            />
          ) : null}
          {filters.topic ? (
            <FilterChip
              field="Intent"
              value={intents.get(filters.topic) ?? filters.topic}
              onRemove={() => setFilters({ topic: null })}
            />
          ) : null}
        </>
      }
    />
  );
}
