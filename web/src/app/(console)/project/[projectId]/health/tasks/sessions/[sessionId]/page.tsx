import { Suspense } from "react";
import { SessionView } from "@/components/console/tasks/SessionView";
import { SessionSkeleton } from "@/components/console/tasks/TasksSkeleton";
import { TASKS_TITLE, TasksNoDatabase } from "@/components/console/tasks/TasksView";
import { agentHealthCrumbs } from "@/lib/console/crumbs";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import {
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { listSessionTurns } from "@/lib/readings/tool-explorer/ledger";
import { loadCatalogNames } from "@/lib/readings/trace-signals/signals/analysis-context";
import { taskHref, tasksHref } from "@/lib/views/tasks/paths";
import { parseMarkedTools } from "@/lib/views/tasks/session";

export const metadata = { title: "Session · Tasks" };

const TASK_ID = /^[A-Za-z0-9_-]{1,128}$/;

type TaskSessionPageProps = {
  params: Promise<{ projectId: string; sessionId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * One conversation turn by turn, opened from a task's example run, with the task's steps marked.
 * Owned (ADR-0004): the project comes from the console scope.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function TaskSessionPage(props: TaskSessionPageProps) {
  return (
    <Suspense fallback={<SessionSkeleton />}>
      <TaskSessionPageContent {...props} />
    </Suspense>
  );
}

async function TaskSessionPageContent({ params, searchParams }: TaskSessionPageProps) {
  const [{ projectId, sessionId }, query] = await Promise.all([params, searchParams]);
  if (!(await dbConfigured())) return <TasksNoDatabase />;
  const { project } = await requireProjectScope(projectId);
  const distinctId = `project:${project.id}`;
  const [turns, names] = await Promise.all([
    loadOrFallback({
      operation: "task_session_turns",
      distinctId,
      fallback: [] as Awaited<ReturnType<typeof listSessionTurns>>,
      load: () =>
        withStatementTimeout((db) => listSessionTurns(project.id, sessionId, db), {
          operation: "task_session_turns",
        }),
    }),
    loadOrFallback({
      operation: "task_session_names",
      distinctId,
      fallback: new Map<string, string>(),
      load: () =>
        withStatementTimeout((db) => loadCatalogNames(project.id, db), {
          operation: "task_session_names",
          timeoutMs: supplementaryReadTimeoutMs(),
        }),
    }),
  ]);
  const task = typeof query.task === "string" && TASK_ID.test(query.task) ? query.task : null;
  const crumbs = [
    ...agentHealthCrumbs(project.id),
    { label: TASKS_TITLE, href: tasksHref(project.id) },
  ];
  return (
    <SessionView
      projectId={project.id}
      sessionId={sessionId}
      turns={turns}
      names={Object.fromEntries(names)}
      highlight={parseMarkedTools(query.tools)}
      crumbs={crumbs}
      backHref={task ? taskHref(project.id, task) : tasksHref(project.id)}
      backLabel={task ? "Back to the task" : "Back to Tasks"}
    />
  );
}
