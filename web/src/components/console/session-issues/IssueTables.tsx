"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { Panel, usePeek } from "@ratel/design-system/panel";
import { EmptyState } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import { ArrowUpRight, CircleCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState, useTransition } from "react";
import { setIssueArchivedAction } from "@/app/(console)/project/[projectId]/improvement/fixes/actions";
import { problemLabel, SEVERITY_LABELS } from "@/lib/readings/trace-problems/copy";
import { PROBLEM_GROUP_LABELS } from "@/lib/readings/trace-problems/groups";
import { formatInteger, formatPercent, MISSING } from "@/lib/synthesis/traces/v2/format";
import type { IssueRef } from "@/lib/views/fixes/archive";
import type { IssueFixLink } from "@/lib/views/health/session-issues/fix-links";
import type { IssueRow } from "@/lib/views/health/session-issues/page-model";
import {
  type ProblemSort,
  type ProblemSortDirection,
  type ProblemsQuery,
  problemsHref,
} from "@/lib/views/health/session-issues/paths";
import type { HealthIssueRow, HealthMatch } from "@/lib/views/health/session-issues/signal-rows";
import { settle } from "@/lib/views/quality/suggestions";
import { plural } from "./copy";
import { issueEffects, issueTitle, noShareReason, shortToolName } from "./effects";
import { HealthPanelBody, IssuePanelBody } from "./PanelBody";

/**
 * The page's two lists. Each is ordered on the server: a figure's header is
 * a link that writes the order into the URL (`sort`, `dir`). A row of Issues
 * or Errors opens the Panel (`?peek=<id>`); a session opens its own page.
 * Tokens and Arguments are left out when no session has any.
 */

interface ListProps {
  projectId: string;
  query: ProblemsQuery;
  /** What the window's sessions sent at all. */
  sent: { tokens: boolean; tokensMeasured: boolean; args: boolean };
  /** The request's time, so relative times match between server and client. */
  now: string;
  /** False where the list is not the page's own (the Agent health Summary): the headers do not order it. */
  sortable?: boolean;
}

const FAINT = "text-fg-faint";

/** A figure column whose header orders the list by it, largest first on the first click. */
function figure<T>(
  props: ListProps,
  sort: ProblemSort,
  header: string,
  cell: (row: T) => ReactNode,
  extra: Partial<Column<T>> = {},
): Column<T> {
  return {
    id: sort,
    header,
    align: "right",
    cell,
    ...(props.sortable === false
      ? {}
      : {
          sortHref: (dir: ProblemSortDirection) =>
            problemsHref(props.projectId, { ...props.query, sort, dir }),
          defaultDirection: "desc" as const,
        }),
    className: "whitespace-nowrap",
    ...extra,
  };
}

/** The Panel over a list: the open row from the URL, kept while it animates out, with `j` and `k` to the rows beside it. */
function usePanel<T>(rows: readonly T[], idOf: (row: T) => string) {
  const peek = usePeek();
  const index = peek.id === null ? -1 : rows.findIndex((row) => idOf(row) === peek.id);
  const current = index >= 0 ? rows[index]! : null;
  const [last, setLast] = useState<T | null>(current);
  if (current && current !== last) setLast(current);
  const step = (by: 1 | -1) => {
    const next = rows[index + by];
    if (index >= 0 && next) peek.open(idOf(next));
  };
  return {
    open: current !== null,
    shown: current ?? last,
    selectedKey: current ? idOf(current) : null,
    openRow: (row: T) => peek.open(idOf(row)),
    onOpenChange: (next: boolean) => {
      if (!next) peek.close();
    },
    onPrevious: () => step(-1),
    onNext: () => step(1),
  };
}

/** What an issue causes, its parts one after another; a dash when it has none of its own. */
function Effects({
  parts,
  full,
}: {
  parts: readonly string[] /** The same parts in plain words, for the title. */;
  full: readonly string[];
}) {
  if (parts.length === 0) return <span className={FAINT}>{MISSING}</span>;
  return (
    <span className="text-ui text-fg-muted" title={full.join(" · ")}>
      {parts.join(" · ")}
    </span>
  );
}

export interface IssuesTableProps extends ListProps {
  rows: readonly IssueRow[];
  /** A kind is chosen: no rows means none of that kind. */
  filtered: boolean;
  /** The few issues behind most of the waste (Fix these first), by id, with their rank: marked where they are in the list. */
  fixFirst?: ReadonlyMap<string, number>;
  /** Every group is listed together: each row says which one it is in. */
  showGroup?: boolean;
  /** Each issue's fix on Fixes, by issue id: the row's next step. Null or absent, the column is left out. */
  fixLinks?: Readonly<Record<string, IssueFixLink>> | null;
  /** Agent health's own issues for this list, after the session issues: they open on Agent health. */
  healthRows?: readonly HealthIssueRow[];
  /** By session issue id: the issues of Agent health it tells too, named in its Panel. */
  matched?: Readonly<Record<string, readonly HealthMatch[]>>;
  /** Issues whose fix was marked applied, by issue id, with what the readings since say. */
  applied?: Readonly<Record<string, string>>;
  /** The one list (`healthOneIssueList`): both sources already in one order; `rows` and `healthRows` are then not listed. */
  oneList?: readonly ListRow[];
  /** The one list's shares of the calls that go wrong, by row id; a row without one is not counted in calls. */
  shares?: ReadonlyMap<string, number>;
  /** "If fixed" Health score points by row id (Agent health's rows, on Agent health): shown in the Panel. */
  points?: Readonly<Record<string, number>>;
  /** `issueArchive`: each row and its Panel can archive it, with Undo. Off, nothing of archiving shows. */
  archive?: boolean;
}

/** A row of the list: a session issue, or one of Agent health's own. */
export type ListRow = IssueRow | HealthIssueRow;
const isHealth = (row: ListRow): row is HealthIssueRow => "signalId" in row;

const FIX_LINK =
  "inline-flex items-center gap-1 rounded-md text-ui font-medium text-fg outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus";

/** A row's next step: its fix on Fixes, or to find the cause in the code. */
function NextStep({ row, link }: { row: ListRow; link: IssueFixLink | undefined }) {
  if (link) {
    return (
      <Link
        href={link.href}
        prefetch={false}
        className={FIX_LINK}
        title={link.title}
        data-issue-fix={link.fixId}
        onClick={(event) => event.stopPropagation()}
      >
        {link.action}
        <ArrowUpRight aria-hidden className="size-3.5" />
      </Link>
    );
  }
  // Its change is not known without the code: the Panel has the evidence to copy.
  if (!isHealth(row)) {
    return (
      <span className="text-xs text-fg-subtle" data-issue-investigate="">
        Investigate
      </span>
    );
  }
  return <span className={FAINT}>{MISSING}</span>;
}

export function IssuesTable({
  rows,
  filtered,
  fixFirst,
  showGroup = false,
  fixLinks = null,
  healthRows = [],
  matched,
  applied = {},
  oneList,
  shares,
  points = {},
  archive = false,
  ...props
}: IssuesTableProps) {
  const { projectId, query, sent, now } = props;
  const router = useRouter();
  const [, startTransition] = useTransition();
  // Archived here and not yet read again: out of the list at once.
  const [archivedIds, setArchivedIds] = useState<ReadonlySet<string>>(new Set());
  const all: readonly ListRow[] =
    oneList ?? (healthRows.length > 0 ? [...rows, ...healthRows] : rows);
  const listed = archivedIds.size > 0 ? all.filter((row) => !archivedIds.has(row.id)) : all;
  // Every row opens the Panel, Agent health's too: `j` and `k` step through the whole list.
  const panel = usePanel(listed, (row) => row.id);
  const setArchived = (id: string, on: boolean) =>
    setArchivedIds((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const refOf = (row: ListRow): IssueRef =>
    isHealth(row)
      ? { kind: "health_issue", signalId: row.signalId }
      : { kind: "session_issue", issueKind: row.kind, subjectKey: row.subjectKey };
  /** Archive: the row leaves at once, with Undo; it comes back with the reason if the server says no. No reason and no confirmation are asked. */
  const archiveRow = (row: ListRow) => {
    setArchived(row.id, true);
    if (panel.selectedKey === row.id) panel.onOpenChange(false);
    startTransition(async () => {
      const outcome = await settle(() => setIssueArchivedAction(projectId, refOf(row), true));
      if (!outcome.ok) {
        setArchived(row.id, false);
        toast({
          title: "Couldn't archive the issue",
          description: outcome.message,
          tone: "danger",
        });
        return;
      }
      toast({
        title: "Issue archived",
        description: "Find it under Archived to put it back.",
        action: {
          label: "Undo",
          onClick: () =>
            startTransition(async () => {
              const back = await settle(() => setIssueArchivedAction(projectId, refOf(row), false));
              if (!back.ok) {
                toast({
                  title: "Couldn't put the issue back",
                  description: back.message,
                  tone: "danger",
                });
                return;
              }
              setArchived(row.id, false);
              router.refresh();
            }),
        },
      });
      router.refresh();
    });
  };
  const ranked = fixFirst !== undefined && fixFirst.size > 0;
  const columns: Column<ListRow>[] = [
    ...(ranked
      ? [
          {
            id: "rank",
            header: "#",
            width: "2.5rem",
            align: "right" as const,
            cell: (row: ListRow) => {
              const rank = fixFirst.get(row.id);
              return rank === undefined ? null : (
                <span className="font-semibold text-fg tabular-nums">{rank}</span>
              );
            },
          },
        ]
      : []),
    {
      id: "issue",
      header: "Issue",
      className: "w-full max-w-0 min-w-56",
      cell: (row) => {
        const rowAttr = isHealth(row)
          ? { "data-health-issue-row": row.kind }
          : { "data-issue-row": row.kind };
        const title = (
          <span className="min-w-0 truncate font-medium text-fg">
            {isHealth(row) ? row.title : issueTitle(row)}
          </span>
        );
        const tool =
          !isHealth(row) && row.toolIds[0] ? (
            <span
              className="min-w-0 shrink truncate font-mono text-xs text-fg-muted"
              title={row.toolIds[0]}
              data-issue-tool=""
            >
              {shortToolName(row.toolIds[0])}
            </span>
          ) : null;
        const chips = (narrow: boolean) => (
          <>
            {isHealth(row) ? (
              // On a narrow screen the source chip goes: the group chip and the Panel say enough.
              <span className={narrow ? "shrink-0 max-md:hidden" : "shrink-0"}>
                <Badge>Agent health</Badge>
              </span>
            ) : null}
            {fixFirst?.has(row.id) ? (
              <span className="shrink-0" data-issue-fix-first={fixFirst.get(row.id)}>
                <Badge>Fix first</Badge>
              </span>
            ) : null}
            {applied[row.id] ? (
              <span
                className="shrink-0"
                data-issue-applied=""
                title="Its fix was marked applied: each reading since says whether the number moved."
              >
                <Badge>Fix applied · {applied[row.id]}</Badge>
              </span>
            ) : null}
            {showGroup ? (
              <span className="shrink-0" data-issue-group-badge={row.group}>
                <Badge>{PROBLEM_GROUP_LABELS[row.group]}</Badge>
              </span>
            ) : null}
          </>
        );
        if (!oneList) {
          return (
            <span className="flex min-w-0 items-center gap-1.5" {...rowAttr}>
              {title}
              {tool}
              {chips(false)}
            </span>
          );
        }
        // The one list: below md the chips take a second line, so the title keeps the full cell.
        return (
          <span
            className="flex min-w-0 flex-col gap-1 md:flex-row md:items-center md:gap-1.5"
            data-issue-cell="stacked"
            {...rowAttr}
          >
            <span className="flex min-w-0 items-center gap-1.5" data-issue-title-line="">
              {title}
              {tool ? <span className="contents max-md:hidden">{tool}</span> : null}
            </span>
            <span
              className="flex flex-wrap items-center gap-1.5 empty:hidden md:shrink-0 md:flex-nowrap"
              data-issue-chips=""
            >
              {/* Below md the tool's name moves under the title, so it never cuts the title short. */}
              {!isHealth(row) && row.toolIds[0] ? (
                <span
                  className="min-w-0 max-w-full truncate font-mono text-xs text-fg-muted md:hidden"
                  title={row.toolIds[0]}
                >
                  {shortToolName(row.toolIds[0])}
                </span>
              ) : null}
              {chips(true)}
            </span>
          </span>
        );
      },
    },
    figure<ListRow>(props, "times", "Times", (row) =>
      formatInteger(isHealth(row) ? row.times : row.occurrences),
    ),
    figure<ListRow>(
      props,
      "sessions",
      "Sessions",
      (row) =>
        isHealth(row) ? <span className={FAINT}>{MISSING}</span> : formatInteger(row.sessions),
      { hiddenBelow: "md" },
    ),
    {
      id: "effects",
      header: "What it causes",
      className: "whitespace-nowrap",
      hiddenBelow: "md",
      cell: (row) =>
        isHealth(row) ? (
          // Agent health's own sentence of what it costs today; it is not counted in the waste.
          <span className="block max-w-80 truncate text-ui text-fg-muted">
            {row.cost || row.claim}
          </span>
        ) : (
          <Effects
            parts={issueEffects(row, sent.tokensMeasured)}
            full={issueEffects(row, sent.tokensMeasured, true)}
          />
        ),
    },
    figure<ListRow>(props, "share", shares ? "Share of calls" : "Share of waste", (row) =>
      shares ? (
        shares.has(row.id) ? (
          formatPercent(shares.get(row.id))
        ) : (
          <span className="text-xs text-fg-subtle" data-not-counted="">
            Not counted in calls
          </span>
        )
      ) : isHealth(row) ? (
        <span className={FAINT} title="Counted by Agent health, apart from the waste.">
          {MISSING}
        </span>
      ) : row.waste ? (
        formatPercent(row.waste.share)
      ) : (
        <span className={FAINT} title={noShareReason(row.kind)}>
          {MISSING}
        </span>
      ),
    ),
    ...(fixLinks
      ? [
          {
            id: "fix",
            header: "Next step",
            className: "whitespace-nowrap",
            hiddenBelow: "lg" as const,
            cell: (row: ListRow) => <NextStep row={row} link={fixLinks[row.id]} />,
          },
        ]
      : []),
    ...(archive
      ? [
          {
            id: "archive",
            header: <span className="sr-only">Archive</span>,
            align: "right" as const,
            // On a phone the row opens the Panel, where Archive is too.
            hiddenBelow: "sm" as const,
            cell: (row: ListRow) => (
              <Button
                size="sm"
                variant="ghost"
                data-issue-archive=""
                onClick={(event) => {
                  event.stopPropagation();
                  archiveRow(row);
                }}
              >
                Archive
              </Button>
            ),
          },
        ]
      : []),
  ];
  const shown = panel.shown;
  // The one list's Panel opens on where the row stands: its share of the calls, and Fix first.
  const importanceOf = (id: string) => ({
    share: shares?.get(id) ?? null,
    fixFirst: fixFirst?.has(id) ?? false,
    ...(points[id] !== undefined ? { points: points[id] } : {}),
  });
  return (
    <>
      <DataTable
        caption="Issues found in sessions"
        columns={columns}
        rows={listed}
        rowKey={(row) => row.id}
        // The few behind most of the waste (Fix first) are tinted in the brand coral.
        rowClassName={(row) =>
          fixFirst?.has(row.id) ? "bg-accent-subtle hover:bg-accent-subtle" : undefined
        }
        sort={{ id: query.sort, direction: query.dir }}
        selectedKey={panel.selectedKey}
        onRowOpen={(row) => panel.openRow(row)}
        empty={
          filtered ? (
            <EmptyState
              title="No issues here"
              description="Pick another group, or a longer window."
            />
          ) : (
            <EmptyState
              icon={CircleCheck}
              title="No issues found"
              description="Nothing in these sessions matched an issue: no errors, no retries or repeats, no slow calls."
            />
          )
        }
      />
      <Panel
        open={panel.open}
        onOpenChange={panel.onOpenChange}
        onPrevious={panel.onPrevious}
        onNext={panel.onNext}
        {...(archive && shown
          ? {
              actions: (
                <Button
                  size="sm"
                  variant="ghost"
                  data-panel-archive=""
                  onClick={() => archiveRow(shown)}
                >
                  Archive
                </Button>
              ),
            }
          : {})}
        title={shown ? (isHealth(shown) ? shown.title : problemLabel(shown)) : ""}
        subtitle={
          shown
            ? isHealth(shown)
              ? `${PROBLEM_GROUP_LABELS[shown.group]} · Agent health, ${plural(shown.times, "time")}`
              : `${PROBLEM_GROUP_LABELS[shown.group]} · ${SEVERITY_LABELS[shown.severity]} severity, ${plural(shown.sessions, "session")}`
            : undefined
        }
      >
        {shown ? (
          isHealth(shown) ? (
            <HealthPanelBody
              projectId={projectId}
              issue={shown}
              fix={fixLinks?.[shown.id] ?? null}
              {...(shares ? { short: importanceOf(shown.id) } : {})}
            />
          ) : (
            <IssuePanelBody
              projectId={projectId}
              issue={shown}
              days={query.days}
              now={now}
              tokensMeasured={sent.tokensMeasured}
              fix={fixLinks?.[shown.id] ?? null}
              also={matched?.[shown.id]}
              {...(shares ? { short: importanceOf(shown.id) } : {})}
            />
          )
        ) : null}
      </Panel>
    </>
  );
}
