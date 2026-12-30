import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { type StatProps, StatRow } from "@ratel/design-system/stat-row";
import { Callout, EmptyState } from "@ratel/design-system/states";
import Link from "next/link";
import type { ReactNode } from "react";
import { LinkSwitch, type LinkSwitchOption } from "@/components/console/settings/LinkSwitch";
import { PROBLEM_KIND_LABELS } from "@/lib/readings/trace-problems/copy";
import {
  PROBLEM_GROUP_LABELS,
  PROBLEM_GROUP_MEANING,
  PROBLEM_GROUPS,
  type ProblemGroup,
} from "@/lib/readings/trace-problems/groups";
import { agentHealthHref, windowPhrase } from "@/lib/readings/trace-signals/view";
import {
  formatCompact,
  formatDuration,
  formatInteger,
  formatTimestamp,
} from "@/lib/synthesis/traces/v2/format";
import type { ArchivedHealthIssue } from "@/lib/views/health/session-issues/archived";
import type { IssueFixLink } from "@/lib/views/health/session-issues/fix-links";
import {
  type ArchivedIssues as ArchivedIssuesModel,
  archivedCount,
  oneListPareto,
  oneListRows,
  paretoSentence,
} from "@/lib/views/health/session-issues/one-list";
import type { ProblemsPageModel } from "@/lib/views/health/session-issues/page-model";
import { problemsHref } from "@/lib/views/health/session-issues/paths";
import {
  type HealthIssueRows,
  healthGroupCounts,
} from "@/lib/views/health/session-issues/signal-rows";
import { ArchivedIssues } from "./ArchivedIssues";
import { plural, SESSION_ISSUES_DESCRIPTION, SESSION_ISSUES_TITLE } from "./copy";
import { FoundIssues } from "./FoundIssues";
import { IssuesTable } from "./IssueTables";
import { ReadIssues } from "./ReadIssues";
import { WithheldNote } from "./WithheldNote";

/**
 * Agent health, Session issues: what goes wrong inside sessions, read from
 * the window's events by rules only. Five figures, then one of three lists
 * (issues, errors added up by cause, sessions), each ordered from its header
 * with the order in the URL. Issues are grouped by the fix they lead to
 * (errors, outages, latency, cost, agent confusion, repeated work, tool
 * related), in one list ordered by each issue's share of the waste; the few
 * behind most of it are marked Fix first.
 * Cost is shown only where model calls were sent.
 */

export { SESSION_ISSUES_DESCRIPTION, SESSION_ISSUES_TITLE } from "./copy";

export function SessionIssuesView({
  windows,
  ...props
}: SessionIssuesBodyProps & {
  /** The time windows the plan allows, as links. */
  windows: readonly LinkSwitchOption[];
}) {
  return (
    <Page>
      <PageHeader
        title={SESSION_ISSUES_TITLE}
        crumbs={[{ label: "Agent health", href: agentHealthHref(props.model.projectId) }]}
        description={SESSION_ISSUES_DESCRIPTION}
        actions={windows.length > 1 ? <LinkSwitch label="Time window" options={windows} /> : null}
      />
      <PageBody>
        <SessionIssuesBody {...props} />
      </PageBody>
    </Page>
  );
}

type SessionIssuesBodyProps = {
  model: ProblemsPageModel;
  /** The request's time, so relative times match between server and client. */
  now: string;
  /** Each issue's fix on Fixes, by issue id; null when the fixes were not read. */
  fixLinks?: Readonly<Record<string, IssueFixLink>> | null;
  /** Agent health's own issues for this list; null when they were not read. */
  health?: HealthIssueRows | null;
  /** List Agent health's own issues after the session issues (`health=1`); off, one line says how many there are. */
  showHealth?: boolean;
  /** Issues whose fix was marked applied, by issue id, with what the readings since say ("Working", "Too early to say"). */
  applied?: Readonly<Record<string, string>>;
  /** The one list (`sessionIssues`): Agent health's own issues sorted in with the session issues, always listed. */
  oneList?: boolean;
  /** Agent health's archived issues (`sessionIssues`); with the page's own archived issues they make "Archived (N)". */
  archivedHealth?: readonly ArchivedHealthIssue[] | null;
};

/**
 * The page's body, under the header the page draws (`SESSION_ISSUES_TITLE`, the crumb to Agent
 * health, the window as links): the figures, the lists and the open issue.
 */
export function SessionIssuesBody({
  model,
  now,
  fixLinks = null,
  health = null,
  showHealth = false,
  applied = {},
  oneList = false,
  archivedHealth = null,
}: SessionIssuesBodyProps) {
  return (
    <Body
      model={model}
      now={now}
      fixLinks={fixLinks}
      health={health}
      showHealth={showHealth || oneList}
      applied={applied}
      oneList={oneList}
      archived={
        model.archived !== undefined
          ? {
              session: model.archived,
              health: archivedHealth ?? [],
              ...(model.archivedReads ? { reads: model.archivedReads } : {}),
              ...(model.archivedFound ? { found: model.archivedFound } : {}),
            }
          : null
      }
    />
  );
}

function Body({
  model,
  now,
  fixLinks,
  health,
  showHealth,
  applied,
  oneList,
  archived,
}: {
  model: ProblemsPageModel;
  now: string;
  fixLinks: Readonly<Record<string, IssueFixLink>> | null;
  health: HealthIssueRows | null;
  showHealth: boolean;
  applied: Readonly<Record<string, string>>;
  oneList: boolean;
  /** What is archived (`sessionIssues`); null with the switch off. */
  archived: ArchivedIssuesModel | null;
}) {
  if (model.state === "unavailable") {
    return (
      <Callout tone="danger" title="Couldn't load session issues">
        Try again in a moment, or pick a shorter window. The rest of Agent health still works.
      </Callout>
    );
  }
  if (model.state === "empty") {
    return (
      <EmptyState
        emblem
        title={`No sessions ${windowPhrase(model.query.days)}`}
        description="Pick a longer window, or check that your agent is sending traces with a session id."
      />
    );
  }
  const { projectId, query, capped, list, sent } = model;
  const shared = { projectId, query, sent, now };
  // Agent health's issues follow the group chosen; a kind is a session issue's, so choosing one leaves them out.
  // The list is the session issues. Agent health's own are added only when asked for: they are found another way, with no cause read from the traces.
  const healthAll = health?.rows ?? [];
  const healthRows = showHealth
    ? healthAll.filter(
        (row) => query.kind === null && (query.group === null || row.group === query.group),
      )
    : [];
  const healthCounts = healthGroupCounts(showHealth ? healthAll : []);
  const here = problemsHref(projectId, query);
  // The one list: both sources in one order, ranked in calls, its Pareto said in one sentence.
  const joined = oneList ? oneListRows(model, health) : null;
  const pareto = joined ? oneListPareto(joined) : null;
  return (
    <div className="flex flex-col gap-6" data-session-issues-view={query.view}>
      {capped ? (
        <Callout tone="warning" title="Showing the newest events only">
          This window holds more than {formatInteger(capped.rowLimit)} events, so the oldest were
          left out. Everything here is read from {formatTimestamp(new Date(capped.since))} on. Pick
          a shorter window to read all of it.
        </Callout>
      ) : null}
      <StatRow stats={statsOf(model)} />
      <WithheldNote model={model} />
      <div className="flex flex-col gap-3">
        {list.view === "issues" && model.groups.length + Object.keys(healthCounts).length > 1 ? (
          <LinkSwitch
            label="Group of issues"
            className="max-w-full flex-wrap self-start"
            options={groupOptions(model, healthCounts)}
          />
        ) : null}
        {list.view === "issues" && query.kind ? (
          <p className="text-xs text-fg-subtle">
            Showing {PROBLEM_KIND_LABELS[query.kind].toLowerCase()} only.{" "}
            <Link
              href={problemsHref(projectId, { ...query, kind: null })}
              className="rounded-sm text-fg-muted underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
            >
              Show every issue
            </Link>
          </p>
        ) : null}
        {list.view === "issues" && query.group ? (
          <p className="text-ui text-fg-muted" data-issue-group={query.group}>
            {PROBLEM_GROUP_MEANING[query.group]}
          </p>
        ) : null}
        {list.view === "issues" && query.group === "errors" ? (
          <NoReasonNote totals={model.totals} />
        ) : null}
        {pareto ? <ParetoLine sentence={paretoSentence(pareto, archivedCount(archived))} /> : null}
        {list.view === "issues" ? (
          <IssuesTable
            {...shared}
            rows={list.rows}
            filtered={query.group !== null || query.kind !== null}
            fixFirst={pareto ? pareto.fixFirst : fixFirstRanks(model)}
            showGroup={query.group === null}
            fixLinks={fixLinks}
            healthRows={healthRows}
            matched={health?.matched}
            applied={applied}
            {...(joined && pareto ? { oneList: joined, shares: pareto.shares } : {})}
            archive={archived !== null}
          />
        ) : null}
        {list.view === "issues" && model.reads && model.reads.length > 0 ? (
          <ReadIssues
            projectId={projectId}
            rows={model.reads}
            days={query.days}
            archive={archived !== null}
          />
        ) : null}
        {list.view === "issues" && model.found && model.found.length > 0 ? (
          <FoundIssues
            projectId={projectId}
            rows={model.found}
            days={query.days}
            archive={archived !== null}
          />
        ) : null}
        {list.view === "issues" && archived ? (
          <ArchivedIssues projectId={projectId} archived={archived} now={now} />
        ) : null}
        {list.view === "issues" && healthAll.length > 0 && !oneList ? (
          <p className="text-xs text-fg-subtle" data-health-more={healthAll.length}>
            Agent health reports {plural(healthAll.length, "issue")} of its own, found from rates
            and not from a cause in the traces.{" "}
            <Link
              href={showHealth ? here : `${here}${here.includes("?") ? "&" : "?"}health=1`}
              className={MORE_LINK}
            >
              {showHealth ? "Hide them" : "List them here"}
            </Link>
            {" · "}
            <Link href={agentHealthHref(projectId)} className={MORE_LINK}>
              Open Agent health
            </Link>
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** The one list's Pareto, one line above it; nothing when no issue counts a call that went wrong. */
export function ParetoLine({ sentence }: { sentence: string | null }) {
  if (!sentence) return null;
  return (
    <p className="text-ui font-medium text-fg" data-one-list-pareto="">
      {sentence}
    </p>
  );
}

const MORE_LINK =
  "rounded-sm text-fg-muted underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus";

/** The few issues of Fix these first, by id, ranked as the Pareto ranks them; empty when nothing went to waste. */
function fixFirstRanks({ focus }: ProblemsPageModel): ReadonlyMap<string, number> {
  return new Map((focus?.causes ?? []).map((cause, index) => [cause.problemId, index + 1]));
}

/**
 * Failed calls that came back as a bare code: the reason was never sent, so
 * nothing on the page can show it. Says what each row reads instead, and the
 * one change that brings the reason in.
 */
function NoReasonNote({ totals }: { totals: ProblemsPageModel["totals"] }) {
  if (totals.noDetailErrors === 0) return null;
  return (
    <p className="text-xs text-fg-muted" data-no-reason-note={totals.noDetailErrors}>
      <span className="font-medium text-fg">
        {formatInteger(totals.noDetailErrors)} of {plural(totals.errors, "failed call")} came back
        with no reason.
      </span>{" "}
      The tool sent only a code, such as validation_failed, so the reason is not in the traces. Each
      error says what its timing and the agent&apos;s next calls still show. To see the reason
      itself, have the tool put it in the error message.
    </p>
  );
}

/** The five figures: sessions with an issue, failed calls, errors with no detail, time in tools, model cost. */
function statsOf({ totals }: ProblemsPageModel): StatProps[] {
  return [
    {
      label: "Sessions with an issue",
      value: formatCompact(totals.sessionsWithProblems),
      hint: `of ${plural(totals.sessions, "session")}`,
    },
    {
      label: "Failed calls",
      value: formatCompact(totals.errors),
      hint: `of ${plural(totals.calls, "call")}`,
    },
    {
      label: "Errors with no detail",
      value: formatCompact(totals.noDetailErrors),
      hint: "a bare code, with no reason to act on",
    },
    {
      label: "Time in tools",
      value: formatDuration(totals.toolMs),
      hint: `${formatDuration(totals.failedMs)} in failed calls`,
    },
    totals.tokensMeasured
      ? {
          label: "Tokens",
          value: formatCompact(totals.tokens),
          hint: `Measured from model calls in ${formatInteger(totals.pricedSessions)} of ${plural(totals.sessions, "session")}`,
        }
      : {
          label: "Tokens, estimated",
          value: `≈ ${formatCompact(totals.tokens)}`,
          hint: "From the arguments the calls carried; no model calls were sent",
        },
  ];
}

const counted = (label: string, count: number): ReactNode => (
  <>
    {label}
    <span className="text-fg-subtle tabular-nums">{formatInteger(count)}</span>
  </>
);

/** Every issue, or the issues of one group; the order stays as chosen. */
/** The groups as links, each counting its session issues and Agent health's own; a group only Agent health fills is listed too. */
function groupOptions(
  { projectId, query, counts, groups }: ProblemsPageModel,
  health: Partial<Record<ProblemGroup, number>> = {},
): LinkSwitchOption[] {
  const session = new Map(groups.map(({ group, count }) => [group, count]));
  const all = PROBLEM_GROUPS.flatMap((group) => {
    const count = (session.get(group) ?? 0) + (health[group] ?? 0);
    return count > 0 ? [{ group, count }] : [];
  });
  const extra = Object.values(health).reduce((total, count) => total + (count ?? 0), 0);
  return [
    {
      href: problemsHref(projectId, { ...query, group: null, kind: null }),
      label: counted("All", counts.issues + extra),
      active: query.group === null && query.kind === null,
    },
    ...all.map(({ group, count }) => ({
      href: problemsHref(projectId, { ...query, group, kind: null }),
      label: (
        <span title={PROBLEM_GROUP_MEANING[group]} className="inline-flex items-center gap-1.5">
          {counted(PROBLEM_GROUP_LABELS[group], count)}
        </span>
      ),
      active: query.group === group && query.kind === null,
    })),
  ];
}
