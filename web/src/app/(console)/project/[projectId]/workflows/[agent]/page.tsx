import { Suspense } from "react";
import { EntityDetailSkeleton } from "@/components/console/agents/AgentsSkeletons";
import { AgentPageContent, type AgentPageProps } from "../../agents/[agent]/detail";
export const metadata = { title: "Workflow" };
/**
 * One workflow: a system whose runs start at an `invoke_workflow` span. The agent detail page,
 * under the Workflows list.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function WorkflowPage(props: AgentPageProps) {
  return (
    <Suspense fallback={<EntityDetailSkeleton list="Workflows" />}>
      <AgentPageContent {...props} list="workflows" />
    </Suspense>
  );
}
