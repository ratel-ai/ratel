import { Suspense } from "react";
import { EntityDetailSkeleton } from "@/components/console/agents/AgentsSkeletons";
import { AgentPageContent, type AgentPageProps } from "../../agents/[agent]/detail";
export const metadata = { title: "Agent" };
/**
 * One agent (RC-775): the key is the URL segment. The approved RP-25 design: the tools come
 * grouped by MCP server with their last error, the flow strip shows each neighbour's numbers, and
 * the corrections sit in the admin's Edit agent menu.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function AgentPage(props: AgentPageProps) {
  return (
    <Suspense fallback={<EntityDetailSkeleton list="Agents" />}>
      <AgentPageContent {...props} list="agents" />
    </Suspense>
  );
}
