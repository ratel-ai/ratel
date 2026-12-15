import { buttonVariants } from "@ratel/design-system/button-variants";
import { Section } from "@ratel/design-system/section";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { Dismissed, Locked } from "@/components/console/health/v2/issue-list-parts";
import { ArchivedIssues } from "@/components/console/session-issues/ArchivedIssues";
import { IssuesTable } from "@/components/console/session-issues/IssueTables";
import type { DismissedSignal } from "@/lib/readings/trace-signals/dismiss";
import { formatInteger } from "@/lib/synthesis/traces/v2/format";
import {
  archivedCount,
  type OneIssueListModel,
  oneListPareto,
  paretoSentence,
} from "@/lib/views/health/session-issues/one-list";

/**
 * Agent health's issues and the Session issues as one list, in place of
 * the issue categories and the Session issues summary. Each row names its group; every row opens
 * the Panel (`?peek=<id>`), and `j` and `k` step through the whole list. The Health score and its
 * harm levels above it are not changed.
 */
export function OneIssueList({
  model,
  now,
  points = {},
  lockedCount = 0,
  upgradeHref = null,
  lockedPlan = null,
  dismissed = [],
}: {
  model: OneIssueListModel;
  now: string;
  /** "If fixed" Health score points, by Agent health issue id. */
  points?: Readonly<Record<string, number>>;
  /** Issues the plan hides, as the issue categories said. */
  lockedCount?: number;
  upgradeHref?: string | null;
  lockedPlan?: string | null;
  /** Issues hidden as slow by design, each with "Show again", as the issue categories listed them. */
  dismissed?: readonly DismissedSignal[];
}) {
  const { page, rows, health, fixLinks, href, archived = null } = model;
  const pareto = oneListPareto(rows);
  return (
    <Section
      title="Issues"
      actions={
        <Link
          href={href}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
          data-one-issue-list-open=""
        >
          {rows.length > 0 ? `See all ${formatInteger(rows.length)} issues` : "See session issues"}
          <ArrowRight aria-hidden />
        </Link>
      }
    >
      <div data-one-issue-list={rows.length} className="flex flex-col gap-3">
        <ParetoLine sentence={paretoSentence(pareto, archivedCount(archived))} />
        <IssuesTable
          projectId={page.projectId}
          query={page.query}
          sent={page.sent}
          now={now}
          sortable={false}
          rows={page.state === "ready" ? page.list.rows : []}
          oneList={rows}
          filtered={false}
          fixFirst={pareto.fixFirst}
          shares={pareto.shares}
          showGroup
          fixLinks={fixLinks}
          matched={health?.matched}
          points={Object.fromEntries(
            Object.entries(points).map(([signalId, value]) => [`health:${signalId}`, value]),
          )}
          archive={archived !== null}
        />
        {lockedCount > 0 ? (
          <Locked count={lockedCount} upgradeHref={upgradeHref} plan={lockedPlan} />
        ) : null}
        {/* With archiving on, the issues hidden as slow by design are among the archived ones. */}
        {archived === null && dismissed.length > 0 ? (
          <Dismissed projectId={page.projectId} dismissed={dismissed} />
        ) : null}
        {archived !== null ? (
          <ArchivedIssues projectId={page.projectId} archived={archived} now={now} />
        ) : null}
      </div>
    </Section>
  );
}

/** The one list's Pareto, one line above it; nothing when no issue counts a call that went wrong. */
function ParetoLine({ sentence }: { sentence: string | null }) {
  if (!sentence) return null;
  return (
    <p className="text-ui font-medium text-fg" data-one-list-pareto="">
      {sentence}
    </p>
  );
}
