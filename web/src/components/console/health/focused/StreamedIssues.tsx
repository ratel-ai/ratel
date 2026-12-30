"use client";

import { type ComponentProps, Suspense, use, useLayoutEffect, useState } from "react";
import { IssueCategories } from "@/components/console/health/focused/IssueCategories";
import type { ListedTaskIssues } from "@/components/console/health/focused/TaskIssuePanel";

/**
 * The Issues list, which shows at once and takes in the issues behind failed tasks when they are
 * matched. It is one list all along: what the reader opened, closed or archived in it stays.
 */
export function StreamedIssues({
  tasks,
  ...list
}: Omit<ComponentProps<typeof IssueCategories>, "tasks"> & {
  /** Resolves to null when the tasks could not be read: the list then stays as it is. */
  tasks: Promise<ListedTaskIssues | null>;
}) {
  const [read, setRead] = useState<ListedTaskIssues | null>(null);
  return (
    <>
      <IssueCategories {...list} tasks={read} />
      <Suspense fallback={null}>
        <Arrived tasks={tasks} onRead={setRead} />
      </Suspense>
    </>
  );
}

function Arrived({
  tasks,
  onRead,
}: {
  tasks: Promise<ListedTaskIssues | null>;
  onRead: (read: ListedTaskIssues | null) => void;
}) {
  const read = use(tasks);
  useLayoutEffect(() => onRead(read), [read, onRead]);
  return null;
}
