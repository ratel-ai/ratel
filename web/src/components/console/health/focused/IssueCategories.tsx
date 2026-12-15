"use client";

import { Badge, StatusDot } from "@ratel/design-system/badge";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import { Tooltip } from "@ratel/design-system/tooltip";
import { ChevronRight, CircleAlert, CircleCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { setIssuesArchivedAction } from "@/app/(console)/project/[projectId]/improvement/fixes/actions";
import { ArchiveButton } from "@/components/console/archive/ArchiveButton";
import { useUntilRead } from "@/components/console/archive/use-until-read";
import { Calculating } from "@/components/console/health/v2/Calculating";
import {
  Dismissed,
  issueColumns,
  Locked,
  StillReading,
} from "@/components/console/health/v2/issue-list-parts";
import { NounTitle } from "@/components/console/health/v2/NounTitle";
import { useIssuePanel } from "@/components/console/health/v2/use-issue-panel";
import { ArchivedIssues } from "@/components/console/session-issues/ArchivedIssues";
import { FoundIssues } from "@/components/console/session-issues/FoundIssues";
import { ReadIssues } from "@/components/console/session-issues/ReadIssues";
import type { DismissedSignal } from "@/lib/readings/trace-signals/dismiss";
import type { EarlyProgress } from "@/lib/readings/trace-signals/signals/early-reading";
import { formatInteger } from "@/lib/synthesis/traces/v2/format";
import type { IssueRef } from "@/lib/views/fixes/archive";
import type { ParetoLead, SessionFixRow } from "@/lib/views/health/grouped-issues";
import type { CategoryRate, IssueCategory } from "@/lib/views/health/issue-categories";
import type { FoundIssueRow } from "@/lib/views/health/issue-judge/found-rows";
import type { ReadIssueRow } from "@/lib/views/health/issue-judge/read-questions";
import type { IssueRow } from "@/lib/views/health/issue-rows";
import type { ArchivedIssues as ArchivedIssuesModel } from "@/lib/views/health/session-issues/one-list";
import { settle } from "@/lib/views/quality/suggestions";

/** Four short lists read as one: no column heads on screen, no line under the last row. */
const FLAT_TABLE = "relative [&_thead]:sr-only [&_tbody_tr:last-child>td]:border-b-0";

/**
 * A category as the section draws it: a level of the Health score, or one of Ratel's groups
 * (`sessionIssues`), which may also list session issues that have a proven fix.
 */
export type ShownCategory = Omit<IssueCategory, "level"> & {
  level: string;
  sessionRows?: readonly SessionFixRow[];
  /** Tidying: starts closed, whatever it costs. */
  quiet?: boolean;
};

interface IssueCategoriesProps {
  projectId: string;
  categories: readonly ShownCategory[];
  /** The Pareto in one sentence above the list (`sessionIssues`); absent today. */
  sentence?: string | null;
  /** The Pareto as a callout, in place of the sentence when given (`sessionIssues`). */
  lead?: ParetoLead | null;
  /** The rows the sentence names, by row key, marked "Fix first" (`sessionIssues`). */
  fixFirst?: readonly string[];
  /**
   * Of `fixFirst`, the rows with a fix of their own; the others are marked "Prioritize". Absent:
   * every one is marked "Fix first".
   */
  withFix?: readonly string[];
  /** By row key, what its badge says on hover: the Pareto and the row's own part of it. */
  notes?: Readonly<Record<string, string>>;
  /** Every issue that counts is known, so an empty category is a healthy one. */
  complete: boolean;
  /** "9 issues across 17 tools, worst first." */
  line: string;
  /** The span the issues were read over when it is not the selected window: "last 31 days". */
  windowLabel: string | null;
  /** False on a plan without example turns. */
  examplesAllowed: boolean;
  /** Issues the plan hides. */
  lockedCount: number;
  /** Where a plan can be picked; null when billing is off. */
  upgradeHref: string | null;
  /** The plan that shows every issue and its turns ("Plus"); null names the limits instead. */
  lockedPlan?: string | null;
  /** Slow tools hidden as slow by design, each with "Show again". */
  dismissed: readonly DismissedSignal[];
  /** The reading is early (RC-225): the list is as of now, more may come. */
  calculating?: { progress: EarlyProgress | null } | null;
  /**
   * `sessionIssues`: each row and its Panel can archive it, with Undo,
   * and "Archived (N)" under the list puts it back. Null or left out, nothing of archiving shows.
   */
  archive?: { archived: ArchivedIssuesModel; now: string; count: number } | null;
  /** An issue's traces right under what to do in its Panel (`sessionIssues`); left out, as today. */
  tracesFirst?: boolean;
  /** The Panel closes on a click on the page outside it (`sessionIssues`); left out, only its close button does. */
  closeOnOutsideClick?: boolean;
  /**
   * With `sessionIssues`, what only a model can find, under the groups: the questions a model
   * read and the issues Ratel's agent found (`sessionIssueModel`), as the
   * Session issues page listed them. Null or left out, neither shows.
   */
  byModels?: {
    reads: readonly ReadIssueRow[];
    found: readonly FoundIssueRow[];
    days: number;
  } | null;
}

/**
 * The issues under the score's four categories, worst first. A category that costs points is
 * open; a healthy one is a quiet row with a check. Each issue opens in the Panel
 * (`?peek=issue:<id>`), where `j` and `k` step across the categories; opening one, by a click, a
 * key or a `#signal-<id>` link, opens its category.
 */
export function IssueCategories({
  projectId,
  categories,
  complete,
  line,
  windowLabel,
  examplesAllowed,
  lockedCount,
  upgradeHref,
  lockedPlan = null,
  dismissed,
  calculating = null,
  sentence = null,
  lead = null,
  fixFirst = [],
  withFix,
  notes = {},
  archive = null,
  tracesFirst = false,
  closeOnOutsideClick = false,
  byModels = null,
}: IssueCategoriesProps) {
  const fixable = withFix ? new Set(withFix) : null;
  const first = new Map<string, FirstMark>(
    fixFirst.map((key) => [
      key,
      { kind: !fixable || fixable.has(key) ? "fix" : "prioritize", note: notes[key] ?? null },
    ]),
  );
  const archivedTotal = archive?.count ?? 0;
  const byModelsCount = (byModels?.reads.length ?? 0) + (byModels?.found.length ?? 0);
  const archiving = useArchiveRows(projectId, categories);
  const shown = archiving.hidden.size > 0 ? categories.map(archiving.leaveOut) : categories;
  const rows = shown.flatMap((category) => category.rows);
  const healthArchive = (row: IssueRow) => {
    if (openRow?.key === row.key) close();
    // A tool archived here alone a moment ago is already archived: the row archives the rest.
    archiving.archive(
      row.key,
      row.memberIds
        .filter((id) => !archiving.hidden.has(memberKey(id)))
        .map((signalId): IssueRef => ({ kind: "health_issue", signalId })),
    );
  };
  const sessionArchive = archive
    ? (row: SessionFixRow) =>
        archiving.archive(row.id, [
          { kind: "session_issue", issueKind: row.issue.kind, subjectKey: row.issue.subjectKey },
        ])
    : null;
  // One tool (or pair) of a row archived from its Panel; the last one left archives the row.
  const memberArchive = (row: IssueRow, memberId: string) => {
    const left = row.memberIds.filter(
      (id) => id !== memberId && !archiving.hidden.has(memberKey(id)),
    );
    if (left.length === 0) {
      healthArchive(row);
      return;
    }
    // The Panel names the issue it is open on: move it to one still listed, so it stays open.
    if (openRow?.key === row.key) openIssue(left[0]!);
    archiving.archive(memberKey(memberId), [{ kind: "health_issue", signalId: memberId }]);
  };
  const { open, openIssue, close, openRow, panel } = useIssuePanel({
    projectId,
    rows,
    examplesAllowed,
    upgradeHref,
    lockedPlan,
    tracesFirst,
    closeOnOutsideClick,
    actions: archive
      ? (row) => <ArchiveButton data-panel-archive="" onClick={() => healthArchive(row)} />
      : null,
    memberArchive: archive
      ? {
          gone: new Set(
            [...archiving.hidden].flatMap((key) =>
              key.startsWith(MEMBER_KEY) ? [key.slice(MEMBER_KEY.length)] : [],
            ),
          ),
          onArchive: memberArchive,
        }
      : null,
  });
  const [toggled, setToggled] = useState<Partial<Record<string, boolean>>>({});
  const [shownRow, setShownRow] = useState<IssueRow | null>(null);
  if (openRow !== shownRow) {
    setShownRow(openRow);
    const level = categories.find((category) =>
      category.rows.some((row) => row.key === openRow?.key),
    )?.level;
    if (level) setToggled((previous) => ({ ...previous, [level]: true }));
  }
  const listed = issueColumns(
    rows,
    (row) => open(row, true),
    (row) => {
      const mark = first.get(row.key);
      return mark ? <FirstBadge mark={mark} /> : null;
    },
  );
  const columns: readonly Column<IssueRow>[] = archive
    ? [...listed, archiveColumn<IssueRow>(healthArchive, "data-issue-archive")]
    : listed;
  // An issue archived here and hidden as slow by design is listed once, under Archived.
  const archivedSignals = new Set(archive?.archived.health.map((issue) => issue.signalId));
  const hiddenSlow = archive
    ? dismissed.filter((item) => !archivedSignals.has(item.id))
    : dismissed;
  return (
    <Section
      title={<NounTitle noun="issue">Issues</NounTitle>}
      description={
        <>
          {line}
          {windowLabel ? (
            <span className="text-fg-subtle"> Read over the {windowLabel}.</span>
          ) : null}
          {calculating ? (
            <Calculating progress={calculating.progress} className="ml-2 align-middle" />
          ) : null}
        </>
      }
    >
      <div data-health-issues={rows.length}>
        {lead ? (
          <div className="mb-3" data-one-list-pareto="" data-pareto-lead="">
            <Callout tone="warning" title={lead.title}>
              {lead.detail}
            </Callout>
          </div>
        ) : sentence ? (
          <p className="mb-3 text-ui font-medium text-fg" data-one-list-pareto="">
            {sentence}
          </p>
        ) : null}
        {/* With issues archived, the line above says how many, and Archived lists them. */}
        {categories.length === 0 && archivedTotal === 0 && byModelsCount === 0 ? (
          <p className="text-ui text-fg-subtle" data-health-issues-none="">
            No issues in the latest reading.
          </p>
        ) : null}
        <div
          className={cn(
            "divide-y divide-line overflow-hidden rounded-lg border border-line bg-raised shadow-card",
            categories.length === 0 && "hidden",
          )}
        >
          {shown.map((category) => (
            <Category
              key={category.level}
              category={category}
              complete={complete}
              columns={columns}
              selectedKey={openRow?.key ?? null}
              open={toggled[category.level] ?? startsOpen(category)}
              onToggle={(next) =>
                setToggled((previous) => ({ ...previous, [category.level]: next }))
              }
              onRowOpen={open}
              onSessionArchive={sessionArchive}
              fixFirst={first}
            />
          ))}
        </div>
        {calculating ? (
          <StillReading progress={calculating.progress} empty={rows.length === 0} />
        ) : null}
        {lockedCount > 0 ? (
          <Locked count={lockedCount} upgradeHref={upgradeHref} plan={lockedPlan} />
        ) : null}
        {hiddenSlow.length > 0 ? <Dismissed projectId={projectId} dismissed={hiddenSlow} /> : null}
        {byModels && byModels.reads.length > 0 ? (
          <ReadIssues
            projectId={projectId}
            rows={byModels.reads}
            days={byModels.days}
            archive={archive !== null}
          />
        ) : null}
        {byModels && byModels.found.length > 0 ? (
          <FoundIssues
            projectId={projectId}
            rows={byModels.found}
            days={byModels.days}
            archive={archive !== null}
          />
        ) : null}
        {archive ? (
          <div className="mt-3">
            <ArchivedIssues projectId={projectId} archived={archive.archived} now={archive.now} />
          </div>
        ) : null}
      </div>
      {panel}
    </Section>
  );
}

/** What costs points is open; without a score, what has an issue. Tidying starts closed. */
function startsOpen({ lost, issues, quiet }: ShownCategory): boolean {
  if (quiet) return false;
  return lost === null ? issues > 0 : lost > 0;
}

/** "Fix first" or "Prioritize"; with a note, it explains itself on hover and on focus. */
function FirstBadge({ mark }: { mark: FirstMark }) {
  const marker =
    mark.kind === "fix" ? { "data-issue-fix-first": "" } : { "data-issue-prioritize": "" };
  const badge = <Badge>{mark.kind === "fix" ? "Fix first" : "Prioritize"}</Badge>;
  if (!mark.note) {
    return (
      <span className="shrink-0" {...marker}>
        {badge}
      </span>
    );
  }
  return (
    <Tooltip content={<span className="block max-w-72">{mark.note}</span>}>
      <span
        tabIndex={0}
        className="shrink-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-focus"
        data-issue-first-note={mark.note}
        {...marker}
      >
        {badge}
      </span>
    </Tooltip>
  );
}

/**
 * How a row the sentence names is marked: "Fix first" with a fix of its own, else "Prioritize";
 * and what the badge says on hover.
 */
interface FirstMark {
  kind: "fix" | "prioritize";
  note: string | null;
}

/** The issue column with "Fix first" or "Prioritize" after the title of the rows the sentence names. */
function withFixFirst<T>(
  columns: readonly Column<T>[],
  marked: (row: T) => FirstMark | null,
): readonly Column<T>[] {
  return columns.map((column) =>
    column.id !== "issue"
      ? column
      : {
          ...column,
          cell: (row: T) => {
            const mark = marked(row);
            if (!mark) return column.cell(row);
            return (
              <span className="flex min-w-0 items-center gap-2">
                {column.cell(row)}
                <FirstBadge mark={mark} />
              </span>
            );
          },
        },
  );
}

function Category({
  category,
  complete,
  columns,
  selectedKey,
  open,
  onToggle,
  onRowOpen,
  onSessionArchive,
  fixFirst,
}: {
  category: ShownCategory;
  complete: boolean;
  columns: readonly Column<IssueRow>[];
  selectedKey: string | null;
  open: boolean;
  onToggle: (open: boolean) => void;
  onRowOpen: (row: IssueRow) => void;
  onSessionArchive: ((row: SessionFixRow) => void) | null;
  fixFirst: ReadonlyMap<string, FirstMark>;
}) {
  const id = useId();
  const healthy = category.healthy && complete;
  return (
    <section
      aria-labelledby={`${id}-title`}
      data-health-category={category.level}
      data-health-category-lost={category.lost ?? undefined}
    >
      <h3>
        <button
          type="button"
          id={`${id}-title`}
          aria-expanded={open}
          aria-controls={`${id}-body`}
          onClick={() => onToggle(!open)}
          className="flex min-h-9 w-full flex-wrap items-center gap-x-2.5 gap-y-0.5 bg-band px-4 py-1.5 text-left text-ui outline-none transition-colors duration-120 hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 text-fg-subtle transition-transform duration-160 ease-enter motion-reduce:transition-none",
              open && "rotate-90",
            )}
          />
          <span className={cn("font-semibold", category.healthy ? "text-fg-muted" : "text-fg")}>
            {category.label}
          </span>
          {category.healthy ? null : (
            <span className="text-fg-subtle tabular-nums">{countLine(category, complete)}</span>
          )}
          <span className="flex-1" />
          {category.rates.length > 0 ? <Rates rates={category.rates} /> : null}
          {category.healthy ? (
            <span className="inline-flex shrink-0 items-center gap-1.5 text-fg-subtle">
              {healthy ? (
                <CircleCheck aria-hidden strokeWidth={1.5} className="size-4 text-success" />
              ) : null}
              {healthy ? "Healthy" : "Nothing to show"}
            </span>
          ) : category.lost ? (
            <span className="min-w-12 shrink-0 text-right font-medium text-fg tabular-nums">
              <span aria-hidden>{"\u2212"}</span>
              <span className="sr-only">minus </span>
              {category.lost}&nbsp;{category.lost === 1 ? "pt" : "pts"}
            </span>
          ) : null}
        </button>
      </h3>
      {/* Closed rows stay in the page, so a `#signal-<id>` link still finds its target. */}
      <div id={`${id}-body`} hidden={!open}>
        <div className="flex flex-col border-t border-line">
          {category.rows.length > 0 ? (
            <DataTable
              caption={`${category.label}: issues, ${category.lost === null ? "worst" : "most points"} first`}
              columns={columns}
              rows={category.rows}
              rowKey={(row) => row.key}
              selectedKey={selectedKey}
              onRowOpen={onRowOpen}
              // The categories read as one list: the column heads are only read aloud.
              className={FLAT_TABLE}
            />
          ) : (category.sessionRows?.length ?? 0) === 0 ? (
            <p className="px-4 py-2 pl-10 text-ui text-fg-subtle">
              {emptyLine(category, complete)}
            </p>
          ) : null}
          {category.sessionRows && category.sessionRows.length > 0 ? (
            <SessionFixTable
              label={category.label}
              rows={category.sessionRows}
              onArchive={onSessionArchive}
              fixFirst={fixFirst}
            />
          ) : null}
        </div>
      </div>
    </section>
  );
}

/** "3 issues", "1 issue, 2 too early to call"; with nothing listed, where the points come from. */
function countLine({ issues, early, rates }: ShownCategory, complete: boolean): string {
  if (issues === 0 && early === 0) {
    if (!complete) return "Issues not shown";
    if (rates.length > 0) return "Measured rates";
  }
  const count = `${issues.toLocaleString("en-US")} ${issues === 1 ? "issue" : "issues"}`;
  const later = `${early.toLocaleString("en-US")} too early to call`;
  if (early === 0) return count;
  return issues === 0 ? later : `${count}, ${later}`;
}

/** Why a category lists no issue. */
function emptyLine({ lost, rates }: ShownCategory, complete: boolean): string {
  if (!complete) return "Nothing to list here.";
  if (lost && rates.length > 0)
    return "No issues in the latest reading. The points come from the rates above.";
  return "No issues here in the latest reading.";
}

/** The measured rates of the category, in its header: how often it went well. */
function Rates({ rates }: { rates: readonly CategoryRate[] }) {
  return (
    <span className="flex flex-wrap gap-x-4 text-fg-subtle max-sm:order-last max-sm:basis-full max-sm:pl-6">
      {rates.map((rate) => (
        <span key={rate.pillar} data-health-rate={rate.pillar} className="whitespace-nowrap">
          {rate.label}{" "}
          <span className="text-fg-muted tabular-nums">{Math.round(rate.good * 100)}%</span>
        </span>
      ))}
    </span>
  );
}

/** Session issues with a proven fix, in the category's own table shape: the issue, Fix now, the calls it wastes, its fix. */
function SessionFixTable({
  label,
  rows,
  onArchive,
  fixFirst,
}: {
  label: string;
  rows: readonly SessionFixRow[];
  onArchive: ((row: SessionFixRow) => void) | null;
  fixFirst: ReadonlyMap<string, FirstMark>;
}) {
  const router = useRouter();
  const listed: readonly Column<SessionFixRow>[] = [
    {
      id: "issue",
      header: "Issue",
      className: "w-full max-w-0 min-w-32",
      cell: (row) => (
        <span
          className="flex min-w-0 items-center gap-2.5 py-1.5"
          data-session-fix-row={row.id}
          data-issue-kind={row.issue.kind}
        >
          <CircleAlert aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-fg-muted" />
          <span className="truncate font-medium text-fg">{row.title}</span>
        </span>
      ),
    },
    {
      id: "status",
      header: "Status",
      width: "7rem",
      className: "max-md:hidden",
      headerClassName: "max-md:hidden",
      cell: () => <StatusDot tone="danger" label="Fix now" className="whitespace-nowrap" />,
    },
    {
      id: "measure",
      header: <span className="sr-only">Measure</span>,
      align: "right",
      cell: (row) =>
        row.calls !== null ? (
          <span className="font-medium whitespace-nowrap text-fg tabular-nums">
            {formatInteger(row.calls)}
            <span className="text-fg-muted"> {row.calls === 1 ? "call" : "calls"}</span>
          </span>
        ) : null,
    },
    {
      id: "action",
      header: <span className="sr-only">Next step</span>,
      cell: (row) => (
        <Link
          href={row.fix.href}
          className={buttonVariants({ variant: "secondary", size: "sm" })}
          data-issue-action="fix"
        >
          Fix
          <span className="sr-only">: {row.fix.title}</span>
        </Link>
      ),
    },
    ...(onArchive ? [archiveColumn(onArchive, "data-session-fix-archive")] : []),
  ];
  const columns = withFixFirst(listed, (row) => fixFirst.get(row.id) ?? null);
  return (
    <DataTable
      caption={`${label}: issues found in sessions, with a proven fix`}
      columns={columns}
      rows={rows}
      rowKey={(row) => row.id}
      onRowOpen={(row) => router.push(row.fix.href)}
      className={FLAT_TABLE}
    />
  );
}

/** The last column of a list with `sessionIssues`: the archive box; on a phone the Panel has it. */
function archiveColumn<T>(
  onArchive: (row: T) => void,
  marker: "data-issue-archive" | "data-session-fix-archive",
): Column<T> {
  return {
    id: "archive",
    header: <span className="sr-only">Archive</span>,
    width: "2.5rem",
    className: "max-sm:hidden",
    headerClassName: "max-sm:hidden",
    cell: (row) => (
      <ArchiveButton
        {...{ [marker]: "" }}
        onClick={(event) => {
          // The row opens its Panel on a click; the button only archives.
          event.stopPropagation();
          onArchive(row);
        }}
      />
    ),
  };
}

/** A row's member archived on its own, in the set of what was archived here: apart from row keys. */
const MEMBER_KEY = "member:";
const memberKey = (signalId: string) => `${MEMBER_KEY}${signalId}`;

/**
 * Archive from the list: the row leaves at once, with Undo in a toast; it comes back with the
 * reason if the server says no. A row that folds several issues archives all of them or none.
 */
function useArchiveRows(projectId: string, source: unknown) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  // Until the list is read again: a Put back further down then shows its row at once.
  const [hidden, setHidden] = useUntilRead<ReadonlySet<string>>(source, () => new Set());
  const setOne = (key: string, on: boolean) =>
    setHidden((previous) => {
      const next = new Set(previous);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  // The issues of a row in one call: all of them change or none. One already in the asked state
  // (archived elsewhere a moment ago) is left as it is.
  const setAll = (refs: readonly IssueRef[], archived: boolean) =>
    settle(() => setIssuesArchivedAction(projectId, refs, archived));
  const archive = (key: string, refs: readonly IssueRef[]) => {
    setOne(key, true);
    startTransition(async () => {
      const outcome = await setAll(refs, true);
      if (!outcome.ok) {
        setOne(key, false);
        toast({
          title: "Couldn't archive the issue",
          description: outcome.message,
          tone: "danger",
        });
        router.refresh();
        return;
      }
      toast({
        title: "Issue archived",
        description: "Find it under Archived to unarchive it.",
        action: {
          label: "Undo",
          onClick: () =>
            startTransition(async () => {
              const back = await setAll(refs, false);
              if (!back.ok) {
                toast({
                  title: "Couldn't unarchive the issue",
                  description: back.message,
                  tone: "danger",
                });
                return;
              }
              setOne(key, false);
              router.refresh();
            }),
        },
      });
      router.refresh();
    });
  };
  /** The category without the rows archived here and not yet read again. */
  const leaveOut = (category: ShownCategory): ShownCategory => ({
    ...category,
    rows: category.rows.filter((row) => !hidden.has(row.key)),
    ...(category.sessionRows
      ? { sessionRows: category.sessionRows.filter((row) => !hidden.has(row.id)) }
      : {}),
  });
  return { hidden, archive, leaveOut };
}
