import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { EntityDetailBodySkeleton } from "@/components/console/agents/AgentsSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { agentsCrumbs } from "@/lib/console/crumbs";
import {
  type AgentPageProps,
  SystemActions,
  SystemBody,
  SystemName,
  type SystemRead,
} from "./detail";

export const metadata = { title: "Agent" };

/**
 * One agent (RC-775): the key is the URL segment. The approved RP-25 design: the tools come
 * grouped by MCP server with their last error, the flow strip shows each neighbour's numbers, and
 * the corrections sit in the admin's Edit agent menu.
 *
 * Synchronous: the header (the crumb to Agents at once, the agent's name and actions each in a
 * small Suspense) and the body in its own, so a click shows the header before any read.
 */
export default function AgentPage({ params, searchParams }: AgentPageProps) {
  const read = Promise.all([params, searchParams]).then(
    ([{ projectId, agent }, search]): SystemRead => ({ projectId, agent, search, list: "agents" }),
  );
  return (
    <Page>
      <ConsoleHeader
        crumbs={agentsCrumbs()}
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
