import { notFound } from "next/navigation";
import { AgentTab } from "@/components/console/agent/AgentTab";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { agentsEnabled } from "@/lib/agents/gate";
import { agentSectionLinks } from "@/lib/agents/sections";
import { listAgentThreads, readAgentThread } from "@/lib/agents/threads/actions";
import { messageDto, threadDto } from "@/lib/agents/threads/dto";
import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { getDb, isDbConfigured } from "@/lib/platform/db/client";

export const dynamic = "force-dynamic";
export const metadata = { title: "Agent" };

/** The project's agent: a chat, and its open and closed threads (ADR-0014). Off, it does not exist. */
export default async function AgentPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ thread?: string }>;
}) {
  const [{ projectId }, query] = await Promise.all([params, searchParams]);
  if (!isDbConfigured()) {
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

  const deps = {
    getSession: async () => ({ user: scope.user }),
    findProjectScope: async () => ({ project: scope.project, organization: scope.organization }),
    enabled: async () => true,
    isRestricted: async () => false,
    store: createDrizzleThreadStore(getDb()),
    scheduleRun: () => {},
  };
  const [listed, opened] = await Promise.all([
    listAgentThreads({ projectId: scope.project.id }, deps),
    query.thread
      ? readAgentThread({ projectId: scope.project.id, threadId: query.thread }, deps)
      : null,
  ]);

  return (
    <AgentTab
      projectId={scope.project.id}
      projectName={scope.project.name}
      viewerId={scope.user.externalId}
      sections={agentSectionLinks(scope.project.id)}
      threads={listed.ok ? listed.threads.map(threadDto) : []}
      opened={
        opened?.ok
          ? {
              thread: { ...threadDto(opened.thread), traceId: opened.thread.traceId },
              messages: opened.messages.map(messageDto),
            }
          : null
      }
    />
  );
}
