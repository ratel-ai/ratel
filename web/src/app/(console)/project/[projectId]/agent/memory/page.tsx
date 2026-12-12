import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AgentMemoryView } from "@/components/console/agent/AgentMemory";
import { AgentSectionSkeleton } from "@/components/console/agent/AgentSkeletons";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { FeatureOff } from "@/components/console/shell/FeatureOff";
import { agentsEnabled } from "@/lib/agents/gate";
import { memoryItemDto } from "@/lib/agents/memory/dto";
import { createDrizzleMemoryStore } from "@/lib/agents/memory/store";
import { agentSectionLinks } from "@/lib/agents/sections";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { getDb } from "@/lib/platform/db/client";
import { dbConfigured } from "@/lib/platform/db/request";
import { showsTurnOnState } from "@/lib/platform/experimental-features";

export const metadata = { title: "Agent memory" };

type AgentMemoryPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * What the agent remembers: the project's items and the member's own (spec 7).
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function AgentMemoryPage(props: AgentMemoryPageProps) {
  return (
    <Suspense fallback={<AgentSectionSkeleton section="memory" />}>
      <AgentMemoryPageContent {...props} />
    </Suspense>
  );
}

async function AgentMemoryPageContent({ params }: AgentMemoryPageProps) {
  const { projectId } = await params;
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Agent">
        The agent needs a database. Set DATABASE_URL to connect one.
      </DatabaseUnavailable>
    );
  }
  const scope = await requireProjectScope(projectId);
  const subject = {
    projectId: scope.project.id,
    organizationId: scope.organization.id,
    actor: scope.user.externalId,
  };
  if (!(await agentsEnabled(subject))) {
    if (showsTurnOnState("agents")) return <FeatureOff flag="agents" />;
    notFound();
  }

  const items = await createDrizzleMemoryStore(getDb()).list(
    scope.project.id,
    scope.user.externalId,
    new Date(),
  );

  return (
    <AgentMemoryView
      projectId={scope.project.id}
      projectName={scope.project.name}
      sections={agentSectionLinks(scope.project.id)}
      items={items.map(memoryItemDto)}
    />
  );
}
