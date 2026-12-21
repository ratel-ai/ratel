import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { EntityDetailBodySkeleton } from "@/components/console/agents/AgentsSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { workflowsCrumbs } from "@/lib/console/crumbs";
import {
  type AgentPageProps,
  SystemActions,
  SystemBody,
  SystemName,
  type SystemRead,
} from "../../agents/[agent]/detail";

export const metadata = { title: "Workflow" };

/**
 * One workflow: a system whose runs start at an `invoke_workflow` span. The agent detail page,
 * under the Workflows list.
 *
 * Synchronous: the header (the crumb to Workflows at once, the workflow's name and actions each
 * in a small Suspense) and the body in its own, so a click shows the header before any read.
 */
export default function WorkflowPage({ params, searchParams }: AgentPageProps) {
  const read = Promise.all([params, searchParams]).then(
    ([{ projectId, agent }, search]): SystemRead => ({
      projectId,
      agent,
      search,
      list: "workflows",
    }),
  );
  return (
    <Page>
      <ConsoleHeader
        crumbs={workflowsCrumbs()}
        title={
          <Suspense fallback={<TextPlaceholder className="w-56" />}>
            {read.then((ids) => (
              <SystemName {...ids} />
            ))}
          </Suspense>
        }
        actions={
          <Suspense fallback={<Skeleton className="h-7 w-32" />}>
            {read.then((ids) => (
              <SystemActions {...ids} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<EntityDetailBodySkeleton />}>
          {read.then((ids) => (
            <SystemBody {...ids} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}
