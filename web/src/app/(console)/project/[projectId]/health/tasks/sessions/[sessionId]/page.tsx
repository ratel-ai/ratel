import { Page, PageBody } from "@ratel/design-system/page-header";
import { Suspense } from "react";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import {
  SESSION_DESCRIPTION,
  SESSION_TITLE,
  SessionTimeline,
  sessionDescription,
} from "@/components/console/tasks/SessionView";
import { SessionSkeleton } from "@/components/console/tasks/TasksSkeleton";
import { TASKS_TITLE } from "@/components/console/tasks/TasksView";
import { agentHealthCrumbs, projectCrumb } from "@/lib/console/crumbs";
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
 * Synchronous: the page draws its header (whether the task's steps are marked comes from the
 * address, in a small Suspense), then the session in its own, so a click shows the header before
 * any read.
 */
export default function TaskSessionPage({ params, searchParams }: TaskSessionPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title={SESSION_TITLE}
        crumbs={[...agentHealthCrumbs(), projectCrumb(TASKS_TITLE, undefined, "/health/tasks")]}
        description={
          <Suspense fallback={SESSION_DESCRIPTION}>
            {searchParams.then((query) => sessionDescription(parseMarkedTools(query.tools)))}
          </Suspense>
        }
      />
      <PageBody>
        <Suspense fallback={<SessionSkeleton />}>
          {Promise.all([params, searchParams]).then(([{ projectId, sessionId }, query]) => (
            <TaskSessionPageContent projectId={projectId} sessionId={sessionId} query={query} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

async function TaskSessionPageContent({
  projectId,
  sessionId,
  query,
}: {
  projectId: string;
  sessionId: string;
  query: Record<string, string | string[] | undefined>;
}) {
  if (!(await dbConfigured()))
    return (
      <DatabaseUnavailableNotice>
        Tasks become available once setup finishes.
      </DatabaseUnavailableNotice>
    );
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
  return (
    <SessionTimeline
      projectId={project.id}
      sessionId={sessionId}
      turns={turns}
      names={Object.fromEntries(names)}
      highlight={parseMarkedTools(query.tools)}
      backHref={task ? taskHref(project.id, task) : tasksHref(project.id)}
      backLabel={task ? "Back to the task" : "Back to Tasks"}
    />
  );
}
