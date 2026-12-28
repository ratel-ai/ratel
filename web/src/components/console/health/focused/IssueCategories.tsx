"use client";

import { Badge, StatusDot } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { usePeek } from "@ratel/design-system/panel";
import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import { Tooltip } from "@ratel/design-system/tooltip";
import { ArrowUpRight, ChevronRight, CircleAlert, CircleCheck, CircleSlash } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type ReactNode, useId, useRef, useState, useTransition } from "react";
import { setIssuesArchivedAction } from "@/app/(console)/project/[projectId]/improvement/fixes/actions";
import { ArchiveButton } from "@/components/console/archive/ArchiveButton";
import { useUntilRead } from "@/components/console/archive/use-until-read";
import { IssueTasks } from "@/components/console/health/focused/IssueTasks";
import {
  type ListedTaskIssues,
  TaskIssuePanel,
} from "@/components/console/health/focused/TaskIssuePanel";
import {
  POINTED_ROW,
  pointedRow,
  useShowPointedRow,
} from "@/components/console/health/focused/use-pointed-row";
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
import { useTurnPanel } from "@/components/console/turn-panel/useTurnPanel";
import { PROBLEM_GROUP_LABELS } from "@/lib/readings/trace-problems/groups";
import type { DismissedSignal } from "@/lib/readings/trace-signals/dismiss";
import type { EarlyProgress } from "@/lib/readings/trace-signals/signals/early-reading";
import { formatInteger } from "@/lib/synthesis/traces/v2/format";
import type { IssueRef } from "@/lib/views/fixes/archive";
import type { ParetoLead, SessionFixRow } from "@/lib/views/health/grouped-issues";
import type { CategoryRate, IssueCategory } from "@/lib/views/health/issue-categories";
import type { FoundIssueRow } from "@/lib/views/health/issue-judge/found-rows";
import type { ReadIssueRow } from "@/lib/views/health/issue-judge/read-questions";
import { type IssueRow, issuePeek, peekedIssue, rowOfIssue } from "@/lib/views/health/issue-rows";
import { shortAbilityTitle } from "@/lib/views/health/missing-abilities/model";
import type { IssueFixLink } from "@/lib/views/health/session-issues/fix-links";
import type { ArchivedIssues as ArchivedIssuesModel } from "@/lib/views/health/session-issues/one-list";
import { hurtsTasks } from "@/lib/views/health/task-issues/model";
import { placeTaskIssues } from "@/lib/views/health/task-issues/place";
import type { TaskIssueRow } from "@/lib/views/health/task-issues/view";
import { settle } from "@/lib/views/quality/suggestions";
import { ROOT_CAUSES_PARAM } from "@/lib/views/traces/sentiment/page-paths";

/** Four short lists read as one: no column heads on screen, no line under the last row. */
const FLAT_TABLE = "relative [&_thead]:sr-only [&_tbody_tr:last-child>td]:border-b-0";

/**
 * A category as the section draws it: a level of the Health score, or one of Ratel's groups
 * (`sessionIssues`), which may also list session issues that have a proven fix.
 */
export type ShownCategory = Omit<IssueCategory, "level"> & {
  level: string;
  sessionRows?: readonly SessionFixRow[];
  /** Issues known by the tasks they hurt, that no other row tells (`placeTaskIssues`). */
  taskRows?: readonly TaskIssueRow[];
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
  /**
   * With `sessionIssues` and `sentimentAnalysis`, what the issues do to the window's tasks: a
   * row's Panel shows it, and the issues no row told yet join their group. Null, neither.
   */
  tasks?: ListedTaskIssues | null;
}

/** One line of the list, whatever found it: they all stand in the same columns. */
type Listed =
  | { from: "health"; key: string; row: IssueRow }
  | { from: "session"; key: string; row: SessionFixRow }
  | { from: "tasks"; key: string; row: TaskIssueRow };

const listedOf = (category: ShownCategory): Listed[] => [
  ...category.rows.map((row): Listed => ({ from: "health", key: row.key, row })),
  ...(category.sessionRows ?? []).map((row): Listed => ({ from: "session", key: row.id, row })),
  ...(category.taskRows ?? []).map((row): Listed => ({ from: "tasks", key: row.id, row })),
];

/** The line with the number of issues the list now has: "10 issues across 6 tools, worst first." */
function lineOf(line: string, added: number, before: number): string {
  if (added === 0) return line;
  const count = `${formatInteger(before + added)} ${before + added === 1 ? "issue" : "issues"}`;
  return /^No (open )?issues/.test(line)
    ? line.replace(/^No (open )?issues/, count)
    : line.replace(/^[\d,]+ issues?\b/, count);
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
  tasks = null,
}: IssueCategoriesProps) {
  const view = tasks?.view ?? null;
  const placed = placeTaskIssues<ShownCategory>(categories, view, (row) => ({
    level: row.group,
    label: PROBLEM_GROUP_LABELS[row.group],
    lost: null,
    rates: [],
    rows: [],
    issues: 0,
    early: 0,
    healthy: false,
  }));
  const router = useRouter();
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
  const shown = archiving.hidden.size > 0 ? placed.map(archiving.leaveOut) : placed;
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
  const archiveSession = (id: string, issue: SessionFixRow["issue"]) => {
    if (peek.id === id) close();
    archiving.archive(id, [
      { kind: "session_issue", issueKind: issue.kind, subjectKey: issue.subjectKey },
    ]);
  };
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
  const peek = usePeek();
  const items = shown.flatMap(listedOf);
  // What a row does to the tasks: its own numbers, or those of the issues it tells.
  const byId = new Map(view ? [...view.rows, ...view.others].map((row) => [row.id, row]) : []);
  const tasksOf = (item: Listed): TaskIssueRow | null => {
    const own =
      item.from === "health"
        ? view?.folded[item.key]
        : item.from === "session"
          ? byId.get(item.key)
          : item.row;
    return own && hurtsTasks(own) ? own : null;
  };
  // A link to an issue that is all a listed row tells opens that row.
  const peekOf = (id: string | null) => {
    const home = id ? view?.opens[id] : undefined;
    return home && rows.some((row) => row.key === home.row) ? issuePeek(home.signal) : id;
  };
  const peeked = peekOf(peek.id);
  const openTask = peeked && !peekedIssue(peeked) ? (byId.get(peeked) ?? null) : null;
  const order = items.flatMap((item) =>
    item.from === "health" ? [item.row.peek] : byId.has(item.key) ? [item.key] : [],
  );
  const turnPanel = useTurnPanel({
    turn: tasks?.turn ?? null,
    openId: view ? peek.id : null,
    backLabel: openTask?.title ?? rowOfIssue(rows, peekedIssue(peeked))?.title ?? "the issue",
  });
  const { open, openIssue, close, openRow, panel } = useIssuePanel({
    projectId,
    rows,
    examplesAllowed,
    upgradeHref,
    lockedPlan,
    tracesFirst,
    closeOnOutsideClick,
    ...(tasks
      ? {
          peekOf,
          order,
          lead: (row: IssueRow) => {
            const own = tasks.view.folded[row.key];
            return own ? (
              <div className="mb-6">
                <IssueTasks row={own} totals={tasks.view} />
              </div>
            ) : null;
          },
        }
      : {}),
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
  const openKey = openRow?.key ?? openTask?.id ?? null;
  const [shownKey, setShownKey] = useState<string | null | undefined>(undefined);
  // An issue opened from Root cause analysis: its row blinks, so the reader sees it is this list's.
  const analysisOpen = useSearchParams()?.get(ROOT_CAUSES_PARAM) === "1";
  const [pointed, setPointed] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useShowPointedRow(listRef, pointed);
  if (openKey !== shownKey) {
    setShownKey(openKey);
    setPointed(pointedRow(shownKey, openKey, analysisOpen));
    const level = placed.find((category) =>
      listedOf(category).some((item) => item.key === openKey),
    )?.level;
    if (level) setToggled((previous) => ({ ...previous, [level]: true }));
  }
  const columns = listedColumns({
    health: issueColumns(
      rows,
      (row) => open(row, true),
      (row) => {
        const mark = first.get(row.key);
        return mark ? <FirstBadge mark={mark} /> : null;
      },
    ),
    first,
    aligned: view !== null,
    fixOf: (row) => tasks?.fixLinks[row.id] ?? null,
    onOpen: (id) => peek.open(id),
    archive: archive ? { health: healthArchive, session: archiveSession } : null,
  });
  const openListed = (item: Listed) => {
    if (item.from === "health") open(item.row);
    else if (item.from === "tasks" || tasksOf(item)) peek.open(item.key);
    else router.push(item.row.fix.href);
  };
  const task = openTask ? order.indexOf(openTask.id) : -1;
  const to = (index: number) => {
    const next = order[index];
    return task >= 0 && next ? () => peek.open(next) : undefined;
  };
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
          {lineOf(line, count(placed) - count(categories), count(categories))}
          {windowLabel ? (
            <span className="text-fg-subtle"> Read over the {windowLabel}.</span>
          ) : null}
          {calculating ? (
            <Calculating progress={calculating.progress} className="ml-2 align-middle" />
          ) : null}
        </>
      }
    >
      <div ref={listRef} data-health-issues={rows.length}>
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
        {placed.length === 0 && archivedTotal === 0 && byModelsCount === 0 ? (
          <p className="text-ui text-fg-subtle" data-health-issues-none="">
            No issues in the latest reading.
          </p>
        ) : null}
        <div
          className={cn(
            "divide-y divide-line overflow-hidden rounded-lg border border-line bg-raised shadow-card",
            placed.length === 0 && "hidden",
          )}
        >
          {shown.map((category) => (
            <Category
              key={category.level}
              category={category}
              complete={complete}
              columns={columns}
              selectedKey={openKey}
              pointedKey={pointed}
              open={toggled[category.level] ?? startsOpen(category)}
              onToggle={(next) =>
                setToggled((previous) => ({ ...previous, [category.level]: next }))
              }
              onRowOpen={openListed}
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
      {tasks ? (
        <TaskIssuePanel
          tasks={tasks}
          open={openTask}
          turnPanel={turnPanel}
          onArchive={archive ? archiveSession : null}
          onPrevious={to(task - 1)}
          onNext={to(task + 1)}
        />
      ) : null}
    </Section>
  );
}

/** How many issues the groups count. */
const count = (categories: readonly ShownCategory[]): number =>
  categories.reduce((sum, one) => sum + one.issues + one.early, 0);

/** What costs points or fails tasks is open; without a score, what has an issue. Tidying starts closed. */
function startsOpen({ lost, issues, quiet, taskRows }: ShownCategory): boolean {
  if (quiet) return false;
  if (taskRows) return true;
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

function Category({
  category,
  complete,
  columns,
  selectedKey,
  pointedKey,
  open,
  onToggle,
  onRowOpen,
}: {
  category: ShownCategory;
  complete: boolean;
  columns: readonly Column<Listed>[];
  selectedKey: string | null;
  /** The row Root cause analysis just opened: it blinks. */
  pointedKey: string | null;
  open: boolean;
  onToggle: (open: boolean) => void;
  onRowOpen: (item: Listed) => void;
}) {
  const id = useId();
  const healthy = category.healthy && complete;
  const items = listedOf(category);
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
          {items.length > 0 ? (
            <DataTable
              caption={`${category.label}: issues, ${category.lost === null ? "worst" : "most points"} first`}
              columns={columns}
              rows={items}
              rowKey={(item) => item.key}
              selectedKey={selectedKey}
              onRowOpen={onRowOpen}
              rowClassName={(item) => (item.key === pointedKey ? POINTED_ROW : undefined)}
              // The categories read as one list: the column heads are only read aloud.
              className={FLAT_TABLE}
            />
          ) : (
            <p className="px-4 py-2 pl-10 text-ui text-fg-subtle">
              {emptyLine(category, complete)}
            </p>
          )}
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

const shortTitle = ({ ability, title }: TaskIssueRow): string =>
  ability ? shortAbilityTitle(ability) : title;

/** Least widths, so an empty cell keeps its place. */
const WIDTHS: Readonly<Record<string, string>> = {
  status: "md:min-w-28",
  measure: "lg:min-w-52",
  points: "sm:min-w-18",
  action: "min-w-28",
  archive: "sm:min-w-14",
};

/** The columns of every row: Agent health's own, and the same places filled for the other issues. */
function listedColumns({
  health,
  first,
  aligned,
  fixOf,
  onOpen,
  archive,
}: {
  health: readonly Column<IssueRow>[];
  first: ReadonlyMap<string, FirstMark>;
  /** Rows of every source are in the groups: an empty cell then keeps its place. */
  aligned: boolean;
  fixOf: (row: TaskIssueRow) => IssueFixLink | null;
  onOpen: (id: string) => void;
  archive: {
    health: (row: IssueRow) => void;
    session: (id: string, issue: SessionFixRow["issue"]) => void;
  } | null;
}): readonly Column<Listed>[] {
  type Other = Exclude<Listed, { from: "health" }>;
  const others: Readonly<Record<string, (item: Other) => ReactNode>> = {
    issue: (item) => {
      const mark = first.get(item.key) ?? null;
      const Icon = item.from === "tasks" && item.row.ability ? CircleSlash : CircleAlert;
      const marker =
        item.from === "tasks"
          ? { "data-task-issue": item.key, "data-issue-kind": item.row.kind }
          : { "data-session-fix-row": item.key, "data-issue-kind": item.row.issue.kind };
      return (
        <span className="flex min-w-0 items-center gap-2.5 py-1.5" {...marker}>
          <Icon aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-fg-subtle" />
          <span className="truncate font-medium text-fg" title={item.row.title}>
            {item.from === "tasks" ? shortTitle(item.row) : item.row.title}
          </span>
          {mark ? <FirstBadge mark={mark} /> : null}
        </span>
      );
    },
    status: (item) => {
      const now = item.from === "session" || item.row.failed > 0;
      return (
        <StatusDot
          tone={now ? "danger" : "neutral"}
          label={now ? "Fix now" : "Watch"}
          className="text-xs whitespace-nowrap text-fg-subtle"
        />
      );
    },
    measure: (item) => {
      const [value, noun] =
        item.from === "session" ? [item.row.calls, "call"] : [item.row.sessions, "session"];
      return value === null ? null : (
        <span className="inline-flex items-baseline gap-2 whitespace-nowrap">
          <span className="font-medium text-fg tabular-nums">{formatInteger(value)}</span>
          <span className="text-left text-xs text-fg-subtle max-lg:sr-only lg:w-36 lg:truncate">
            {value === 1 ? noun : `${noun}s`}
          </span>
        </span>
      );
    },
    action: (item) => {
      const fix = item.from === "session" ? item.row.fix : fixOf(item.row);
      return fix ? (
        <Link
          href={fix.href}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
          data-issue-action="fix"
        >
          Fix
          <span className="sr-only">: {fix.title}</span>
          <ArrowUpRight aria-hidden />
        </Link>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onOpen(item.key)}
          data-issue-action="details"
        >
          Details
          <span className="sr-only">: {item.row.title}</span>
        </Button>
      );
    },
  };
  const columns = health.map(
    ({ cell, ...column }): Column<Listed> => ({
      ...column,
      // Each group is a table of its own: their columns stand under each other.
      ...(aligned ? { className: cn(column.className, WIDTHS[column.id]) } : {}),
      cell: (item) =>
        item.from === "health" ? cell(item.row) : (others[column.id]?.(item) ?? null),
    }),
  );
  return [
    ...columns,
    ...(archive ? [archiveColumn(archive, aligned ? WIDTHS.archive : undefined)] : []),
  ];
}

/** The last column of a list with `sessionIssues`: the archive box; on a phone the Panel has it. */
function archiveColumn(
  archive: {
    health: (row: IssueRow) => void;
    session: (id: string, issue: SessionFixRow["issue"]) => void;
  },
  least?: string,
): Column<Listed> {
  return {
    id: "archive",
    header: <span className="sr-only">Archive</span>,
    width: "2.5rem",
    className: cn("max-sm:hidden", least),
    headerClassName: "max-sm:hidden",
    cell: (item) => {
      const issue = item.from === "health" ? null : item.row.issue;
      // A missing ability is no stored issue: there is nothing to archive.
      if (item.from !== "health" && !issue) return null;
      return (
        <ArchiveButton
          {...{ [item.from === "health" ? "data-issue-archive" : "data-session-fix-archive"]: "" }}
          onClick={(event) => {
            // The row opens its Panel on a click; the button only archives.
            event.stopPropagation();
            if (item.from === "health") archive.health(item.row);
            else if (issue) archive.session(item.key, issue);
          }}
        />
      );
    },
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
    ...(category.taskRows
      ? { taskRows: category.taskRows.filter((row) => !hidden.has(row.id)) }
      : {}),
  });
  return { hidden, archive, leaveOut };
}
