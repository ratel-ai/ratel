import { notFound } from "next/navigation";
import { AgentMemoryView } from "@/components/console/agent/AgentMemory";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { agentsEnabled } from "@/lib/agents/gate";
import { memoryItemDto } from "@/lib/agents/memory/dto";
import { createDrizzleMemoryStore } from "@/lib/agents/memory/store";
import { agentSectionLinks } from "@/lib/agents/sections";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { getDb } from "@/lib/platform/db/client";
import { dbConfigured } from "@/lib/platform/db/request";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Agent memory" };

/** What the agent remembers: the project's items and the member's own (spec 7). */
export default async function AgentMemoryPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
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
  if (!(await agentsEnabled(subject))) notFound();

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
