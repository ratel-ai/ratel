import { Callout } from "@ratel/design-system/states";
import type { ImportIssue } from "@/lib/views/health/import-issues";

/**
 * A failed or stopped history import, as an issue above the score (RP-1802): the reading is
 * missing the days it was to read. One callout per import; none when every import settled well.
 */
export function ImportIssuesCallout({
  issues,
  action = null,
}: {
  issues: readonly ImportIssue[];
  /** The importer's button, to run it again; null without an importer. */
  action?: React.ReactNode;
}) {
  if (issues.length === 0) return null;
  return (
    <>
      {issues.map((issue) => (
        <div key={issue.importId} data-health-import-issue={issue.status}>
          <Callout
            tone="warning"
            title={issue.claim}
            action={issue.status === "failed" ? action : null}
          >
            {issue.fix}
          </Callout>
        </div>
      ))}
    </>
  );
}
