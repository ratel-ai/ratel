"use client";

import { buttonVariants } from "@ratel/design-system/button-variants";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { Section } from "@ratel/design-system/section";
import { StatRow } from "@ratel/design-system/stat-row";
import { ArrowRight, CircleCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { plural, SESSION_ISSUES_TITLE } from "@/components/console/session-issues/copy";
import { issueEffects, issueTitle } from "@/components/console/session-issues/effects";
import { ParetoChart } from "@/components/console/session-issues/ParetoChart";
import { savingStats } from "@/components/console/session-issues/saving-stats";
import { windowPhrase } from "@/lib/readings/trace-signals/view";
import { formatInteger, formatPercent } from "@/lib/synthesis/traces/v2/format";
import { FOCUS_TARGET, type IssueRow } from "@/lib/views/health/session-issues/page-model";
import { problemPeekHref } from "@/lib/views/health/session-issues/paths";
import type { SessionIssuesSummaryModel } from "@/lib/views/health/session-issues/summary-row";
import { NounTitle } from "./NounTitle";

/**
 * Session issues on the Summary, right under its issues
 * (`cloud-health-session-issues`): only the few issues behind most of the
 * waste (the Pareto). One sentence, the chart, what fixing them saves, and
 * one row per issue: what it is, how often, what it causes, its share. Each
 * row opens it on the Session issues page, which lists every issue.
 */

export function SessionIssuesSummary({ model }: { model: SessionIssuesSummaryModel }) {
  const state =
    model.sessions === 0
      ? "no_sessions"
      : model.issueCount === 0
        ? "none"
        : model.focus && model.top.length > 0
          ? "ready"
          : "no_waste";
  return (
    <Section
      title={<NounTitle noun="issue">{SESSION_ISSUES_TITLE}</NounTitle>}
      actions={
        <Link
          href={model.href}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
          data-session-issues-open=""
        >
          {model.issueCount > 0
            ? `See all ${formatInteger(model.issueCount)} issues`
            : "See session issues"}
          <ArrowRight aria-hidden />
        </Link>
      }
    >
      <div data-health-session-issues={state} className="flex flex-col gap-4">
        {state === "no_sessions" ? (
          <p className="text-ui text-fg-muted">No sessions {windowPhrase(model.windowDays)}.</p>
        ) : state === "none" ? (
          <p className="flex items-center gap-2 text-ui text-fg-muted">
            <CircleCheck aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-success" />
            None {windowPhrase(model.windowDays)}: no call failed, was retried or repeated, ran slow
            or sent large arguments in {plural(model.sessions, "session")}.
          </p>
        ) : state === "no_waste" ? (
          <p className="text-ui text-fg-muted">
            {plural(model.issueCount, "issue")} in {plural(model.sessionsWithIssues, "session")},
            and none of them wasted a call, time or arguments.
          </p>
        ) : (
          <FixFirst model={model} />
        )}
      </div>
    </Section>
  );
}

function FixFirst({ model }: { model: SessionIssuesSummaryModel }) {
  const router = useRouter();
  const focus = model.focus!;
  const few = model.top.length;
  const open = (row: IssueRow) =>
    router.push(
      problemPeekHref(model.projectId, { view: "issues", days: model.windowDays }, row.id),
    );
  const columns: Column<IssueRow>[] = [
    {
      id: "rank",
      header: "#",
      width: "2.5rem",
      align: "right",
      cell: (row) => (
        <span className="text-fg-subtle tabular-nums">{model.top.indexOf(row) + 1}</span>
      ),
    },
    {
      id: "issue",
      header: "Issue",
      className: "w-full max-w-0 min-w-48",
      cell: (row) => (
        <span className="block min-w-0 truncate font-medium text-fg" data-summary-issue={row.kind}>
          {issueTitle(row)}
        </span>
      ),
    },
    {
      id: "times",
      header: "Times",
      align: "right",
      className: "whitespace-nowrap",
      cell: (row) => formatInteger(row.occurrences),
    },
    {
      id: "effects",
      header: "What it causes",
      className: "whitespace-nowrap",
      hiddenBelow: "md",
      cell: (row) => {
        return (
          <span
            className="text-ui text-fg-muted"
            title={issueEffects(row, model.tokensMeasured, true).join(" · ")}
          >
            {issueEffects(row, model.tokensMeasured).join(" · ")}
          </span>
        );
      },
    },
    {
      id: "share",
      header: "Share of waste",
      align: "right",
      className: "whitespace-nowrap",
      cell: (row) => formatPercent(row.waste?.share ?? 0),
    },
  ];

  return (
    <div className="flex flex-col gap-4" data-summary-fix-first={few}>
      <p className="text-ui text-fg">
        {few === 1 ? "Fix this one issue" : `Fix these ${few} issues`} and{" "}
        {formatPercent(focus.share)} of what goes wrong in these sessions goes with{" "}
        {few === 1 ? "it" : "them"}.
      </p>
      <div className="flex flex-wrap items-end gap-x-8 gap-y-4">
        <ParetoChart
          bars={focus.bars}
          few={few}
          share={focus.share}
          causeCount={focus.causeCount}
          target={FOCUS_TARGET}
          tokensMeasured={focus.tokensMeasured}
        />
        <div className="min-w-0 flex-1 basis-80">
          <StatRow stats={savingStats(focus)} />
        </div>
      </div>
      <DataTable
        caption="The issues to fix first"
        columns={columns}
        rows={model.top}
        rowKey={(row) => row.id}
        onRowOpen={open}
      />
    </div>
  );
}
