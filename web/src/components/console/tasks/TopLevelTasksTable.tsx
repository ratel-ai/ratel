"use client";

import { type Column, DataTable } from "@ratel/design-system/data-table";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { TaskDot, TaskStatusBadge, ToolChain } from "@/components/console/tasks/TaskMarks";
import { formatCount } from "@/lib/views/tasks/format";
import type { TaskRow } from "@/lib/views/tasks/model";
import { topLevelTasksHref } from "@/lib/views/tasks/paths";

/** Show one row per task. */
export function TopLevelTasksTable({
  projectId,
  rows,
}: {
  projectId: string;
  rows: readonly TaskRow[];
}) {
  const router = useRouter();
  const columns: Column<TaskRow>[] = [
    {
      id: "task",
      header: "Task",
      // The room left, so a long chain wraps instead of pushing the status off a phone.
      className: "w-full max-w-0 py-2",
      cell: (task) => (
        <span className="flex min-w-0 items-start gap-2" data-task-row={task.id}>
          <TaskDot color={task.color} className="mt-1.5" />
          <Link
            href={topLevelTasksHref(projectId, task.id)}
            className="min-w-0 rounded-sm text-fg outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
          >
            <ToolChain name={task.name} steps={task.steps} />
          </Link>
        </span>
      ),
    },
    {
      id: "status",
      header: "Status",
      width: "7rem",
      cell: (task) => <TaskStatusBadge status={task.status} />,
    },
    {
      id: "runs",
      header: "Runs",
      align: "right",
      width: "6rem",
      hiddenBelow: "md",
      cell: (task) => formatCount(task.runs),
    },
  ];
  return (
    <DataTable
      caption="Tasks, busiest first"
      columns={columns}
      rows={rows}
      rowKey={(task) => task.id}
      onRowOpen={(task) => router.push(topLevelTasksHref(projectId, task.id))}
    />
  );
}
