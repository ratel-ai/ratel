import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import {
  TASK_SIMULATIONS_DESCRIPTION,
  TASK_SIMULATIONS_TITLE,
} from "@/components/console/tasks/copy";
import { SESSION_DESCRIPTION, SESSION_TITLE } from "@/components/console/tasks/SessionView";
import { TASKS_TITLE } from "@/components/console/tasks/TasksView";
import { agentHealthCrumbs } from "@/lib/console/crumbs";

/**
 * The task pages while they load: each page's real header (crumbs as text
 * until the page knows its project, a placeholder only where data goes: a
 * task's name, its sentence, its status), the numbers and the rows (a name
 * over its step pins) or the pipeline they will hold, so nothing moves when
 * the data lands (DESIGN.md, Loading).
 */

function Stats({ count }: { count: number }) {
  return (
    <div
      aria-hidden
      className={`grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line ${count === 5 ? "lg:grid-cols-5" : "lg:grid-cols-4"}`}
    >
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="flex flex-col gap-2 bg-app p-4">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-6 w-14" />
          <Skeleton className="h-3 w-24" />
        </div>
      ))}
    </div>
  );
}

export function TasksSkeleton({ topLevel = false }: { topLevel?: boolean } = {}) {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading tasks…
      </span>
      <PageHeader title={TASKS_TITLE} crumbs={topLevel ? undefined : agentHealthCrumbs()} />
      <PageBody wide>
        <Stats count={4} />
        <div aria-hidden data-tasks-skeleton="">
          <div className="flex h-9 items-center gap-6 border-b border-line px-3">
            <Skeleton className="h-3 w-12" />
            <Skeleton className="ml-auto h-3 w-12" />
            <Skeleton className="h-3 w-12" />
            <Skeleton className="h-3 w-20" />
          </div>
          {Array.from({ length: 6 }, (_, index) => (
            <div
              key={index}
              className={`flex ${topLevel ? "h-9" : "h-16"} items-center gap-6 border-b border-line px-3`}
            >
              <div className="flex w-1/3 flex-col gap-2">
                <Skeleton className="h-3 w-2/3" />
                {!topLevel ? (
                  <div className="flex items-center gap-2 pl-4">
                    <Skeleton className="h-5 w-24" />
                    <Skeleton className="h-5 w-28" />
                  </div>
                ) : null}
              </div>
              <Skeleton className="ml-auto h-3 w-14" />
              <Skeleton className="h-3 w-10" />
              <Skeleton className="h-3 w-24" />
            </div>
          ))}
        </div>
      </PageBody>
    </Page>
  );
}

export function TaskSkeleton() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading the task…
      </span>
      <PageHeader
        // The page's one crumb (TaskView), here before it can link.
        crumbs={[{ label: TASKS_TITLE }]}
        title={
          <span className="inline-flex min-w-0 items-center gap-2.5">
            {/* The task's colour bar, then its name. */}
            <span aria-hidden className="inline-block h-5 w-1 shrink-0 rounded-full bg-hover" />
            <span className="sr-only">Task</span>
            <TextPlaceholder className="w-48" />
          </span>
        }
        description={<TextPlaceholder className="w-96" />}
        actions={
          <span className="text-sm">
            <TextPlaceholder className="w-16" />
          </span>
        }
      />
      <PageBody>
        <Stats count={4} />
        <div aria-hidden className="flex flex-col gap-8" data-task-skeleton="">
          <div className="flex flex-col gap-3">
            <Skeleton className="h-4 w-20" />
            <div className="flex flex-col gap-6 md:flex-row md:gap-14">
              {Array.from({ length: 3 }, (_, index) => (
                <div key={index} className="flex flex-col gap-2">
                  <Skeleton className="h-8 w-44" />
                  <Skeleton className="h-3 w-32" />
                  <Skeleton className="h-3 w-24" />
                </div>
              ))}
            </div>
          </div>
          <Skeleton className="h-12 w-full rounded-lg" />
          <div className="flex flex-col gap-3">
            <Skeleton className="h-4 w-20" />
            {Array.from({ length: 3 }, (_, index) => (
              <Skeleton key={index} className="h-11 w-full" />
            ))}
          </div>
        </div>
      </PageBody>
    </Page>
  );
}

/** A session while it loads: its header (Agent health / Tasks / Session) and a few turns of steps. */
export function SessionSkeleton() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading the session…
      </span>
      <PageHeader
        title={SESSION_TITLE}
        crumbs={[...agentHealthCrumbs(), { label: TASKS_TITLE }]}
        description={SESSION_DESCRIPTION}
      />
      <PageBody>
        <div aria-hidden className="flex flex-col gap-1.5">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-3 w-64" />
        </div>
        <div aria-hidden className="flex flex-col">
          {Array.from({ length: 5 }, (_, index) => (
            <div
              key={index}
              className="grid grid-cols-[7rem_minmax(0,1fr)] items-start gap-4 border-b border-line py-3"
            >
              <div className="flex flex-col gap-1.5">
                <Skeleton className="h-3 w-12" />
                <Skeleton className="h-3 w-16" />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {Array.from({ length: 3 + (index % 3) }, (_, step) => (
                  <Skeleton key={step} className="h-6 w-24" />
                ))}
              </div>
            </div>
          ))}
        </div>
      </PageBody>
    </Page>
  );
}

/** A task's Simulations while they load: the task's name leads the crumbs, the rest is the page's own. */
export function TaskSimulationsSkeleton() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading simulations…
      </span>
      <PageHeader
        title={TASK_SIMULATIONS_TITLE}
        crumbs={[{ label: <TextPlaceholder className="w-40" /> }]}
        description={TASK_SIMULATIONS_DESCRIPTION}
      />
      <PageBody wide>
        <Skeleton className="h-32" />
        <Skeleton className="h-48" />
      </PageBody>
    </Page>
  );
}

/** One simulation while it loads: the crumb to Simulations, the fix's name and title waiting. */
export function TaskSimulationSkeleton() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading simulation…
      </span>
      <PageHeader
        title={<TextPlaceholder className="w-48" />}
        crumbs={[{ label: "Simulations" }]}
        description={<TextPlaceholder className="w-80" />}
      />
      <PageBody>
        <Skeleton className="h-32" />
        <Skeleton className="h-64" />
      </PageBody>
    </Page>
  );
}
