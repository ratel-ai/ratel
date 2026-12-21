import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { SESSION_DESCRIPTION, SESSION_TITLE } from "@/components/console/tasks/SessionView";
import { TASKS_TITLE } from "@/components/console/tasks/TasksView";
import { agentHealthCrumbs } from "@/lib/console/crumbs";

/**
 * The task pages' bodies while they load: the numbers and the rows (a name
 * over its step pins) or the pipeline they will hold, so nothing moves when
 * the data lands (DESIGN.md, Loading). Each task page draws its real header
 * itself, outside its Suspense. A session still draws its header here.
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

/** Tasks' body while it loads: the numbers, then the rows. The page draws its header. */
export function TasksSkeleton({ topLevel = false }: { topLevel?: boolean } = {}) {
  return (
    <PageBody wide>
      <span role="status" className="sr-only">
        Loading tasks…
      </span>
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
  );
}

/** A task's body while it loads: its numbers, its steps and its sections. The page draws its header. */
export function TaskSkeleton() {
  return (
    <PageBody>
      <span role="status" className="sr-only">
        Loading the task…
      </span>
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

/** A task's Simulations' body while they load. The page draws its header. */
export function TaskSimulationsSkeleton() {
  return (
    <>
      <span role="status" className="sr-only">
        Loading simulations…
      </span>
      <Skeleton className="h-32" />
      <Skeleton className="h-48" />
    </>
  );
}

/** One simulation's body while it loads. The page draws its header. */
export function TaskSimulationSkeleton() {
  return (
    <>
      <span role="status" className="sr-only">
        Loading simulation…
      </span>
      <Skeleton className="h-32" />
      <Skeleton className="h-64" />
    </>
  );
}
