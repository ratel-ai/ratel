import { TaskIssueList } from "@/components/console/health/focused/TaskIssueList";
import type { PanelTurn } from "@/components/console/turn-panel/useTurnPanel";
import type { IssueFixLink } from "@/lib/views/health/session-issues/fix-links";
import type { TaskIssuesReport } from "@/lib/views/health/task-issues/load";
import { taskIssuesView } from "@/lib/views/health/task-issues/view";

/** The issues that failed or slowed down tasks, once they are matched; nothing when the read failed. */
export async function TaskIssuesSection({
  report,
  fixLinks,
  tokensMeasured,
  now,
  turn,
}: {
  report: Promise<TaskIssuesReport | null>;
  fixLinks: Readonly<Record<string, IssueFixLink>> | null;
  tokensMeasured: boolean;
  now: string;
  /** The turn the address opens in an issue's panel; null when it opens none. */
  turn: Promise<PanelTurn | null> | null;
}) {
  const [read, opened] = await Promise.all([report, turn]);
  if (!read) return null;
  return (
    <TaskIssueList
      view={taskIssuesView(read)}
      fixLinks={fixLinks ?? {}}
      tokensMeasured={tokensMeasured}
      now={now}
      turn={opened}
    />
  );
}
