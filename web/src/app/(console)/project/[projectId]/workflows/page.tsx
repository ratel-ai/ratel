import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import { EntityListBodySkeleton } from "@/components/console/agents/AgentsSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { type AgentsPageProps, SystemsListBody, SystemsWindow } from "../agents/list";

export const metadata = { title: "Workflows" };

/**
 * A project's workflows: systems whose runs start at an `invoke_workflow` span.
 *
 * Synchronous: the header (the title at once, the window control once the address is read) and
 * the list in a Suspense, so a click shows the header before any read.
 */
export default function WorkflowsPage({ params, searchParams }: AgentsPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title={metadata.title}
        actions={
          <Suspense fallback={<Skeleton className="h-7 w-32" />}>
            {searchParams.then((search) => (
              <SystemsWindow search={search} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<EntityListBodySkeleton />}>
          {Promise.all([params, searchParams]).then(([{ projectId }, search]) => (
            <SystemsListBody projectId={projectId} search={search} workflows={true} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}
