import { TaskIssueList } from "@/components/console/health/focused/TaskIssueList";
import type { IssueFixLink } from "@/lib/views/health/session-issues/fix-links";
import type { TaskIssuesReport } from "@/lib/views/health/task-issues/load";
import { taskIssuesView } from "@/lib/views/health/task-issues/view";

/** The issues that failed or slowed down tasks, once they are matched; nothing when the read failed. */
export async function TaskIssuesSection({
  report,
  fixLinks,
  tokensMeasured,
  now,
}: {
  report: Promise<TaskIssuesReport | null>;
  fixLinks: Readonly<Record<string, IssueFixLink>> | null;
  tokensMeasured: boolean;
  now: string;
}) {
  const read = await report;
  if (!read) return null;
  return (
    <TaskIssueList
      view={taskIssuesView(read)}
      fixLinks={fixLinks ?? {}}
      tokensMeasured={tokensMeasured}
      now={now}
    />
  );
}
