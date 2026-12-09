import { buttonVariants } from "@ratel/design-system/button-variants";
import { Section } from "@ratel/design-system/section";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { IssuesTable } from "@/components/console/session-issues/IssueTables";
import { formatInteger } from "@/lib/synthesis/traces/v2/format";
import type { OneIssueListModel } from "@/lib/views/health/session-issues/one-list";

/**
 * Agent health's issues and the Session issues as one list (`healthOneIssueList`), in place of
 * the issue categories and the Session issues summary. Each row names its group; every row opens
 * the Panel (`?peek=<id>`), and `j` and `k` step through the whole list. The Health score and its
 * harm levels above it are not changed.
 */
export function OneIssueList({ model, now }: { model: OneIssueListModel; now: string }) {
  const { page, rows, health, fixLinks, href } = model;
  const fixFirst = new Map(
    (page.focus?.causes ?? []).map((cause, index) => [cause.problemId, index + 1]),
  );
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
      <div data-one-issue-list={rows.length}>
        <IssuesTable
          projectId={page.projectId}
          query={page.query}
          sent={page.sent}
          now={now}
          sortable={false}
          rows={page.state === "ready" ? page.list.rows : []}
          oneList={rows}
          filtered={false}
          fixFirst={fixFirst}
          showGroup
          fixLinks={fixLinks}
          matched={health?.matched}
        />
      </div>
    </Section>
  );
}
