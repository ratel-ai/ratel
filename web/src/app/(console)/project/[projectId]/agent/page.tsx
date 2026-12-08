import { notFound } from "next/navigation";
import { AgentTab } from "@/components/console/agent/AgentTab";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { FeatureOff } from "@/components/console/shell/FeatureOff";
import { memberCards } from "@/lib/agents/cards/list";
import { createDrizzleCardStore } from "@/lib/agents/cards/store";
import { agentsEnabled } from "@/lib/agents/gate";
import { agentSectionLinks } from "@/lib/agents/sections";
import { listAgentThreads, readAgentThread } from "@/lib/agents/threads/actions";
import { createDrizzleApprovalStore } from "@/lib/agents/threads/approvals";
import { messageDto, threadDto } from "@/lib/agents/threads/dto";
import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { getDb, isDbConfigured } from "@/lib/platform/db/client";
import { showsTurnOnState } from "@/lib/platform/experimental-features";

export const dynamic = "force-dynamic";
export const metadata = { title: "Agent" };

/**
 * The project's agent as a triage chat (ADR-0016): the member's threads, those of their waiting
 * cards first, and one chat column. Off, it does not exist.
 */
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
  if (!(await agentsEnabled(subject))) {
    if (showsTurnOnState("agents")) return <FeatureOff flag="agents" />;
    notFound();
  }

  const deps = {
    getSession: async () => ({ user: scope.user }),
    findProjectScope: async () => ({ project: scope.project, organization: scope.organization }),
    enabled: async () => true,
    isRestricted: async () => false,
    store: createDrizzleThreadStore(getDb()),
    approvals: createDrizzleApprovalStore(getDb()),
    scheduleRun: () => {},
  };
  const [listed, opened, cards] = await Promise.all([
    listAgentThreads({ projectId: scope.project.id }, deps),
    query.thread
      ? readAgentThread({ projectId: scope.project.id, threadId: query.thread }, deps)
      : null,
    memberCards(
      createDrizzleCardStore(getDb()),
      scope.project.id,
      scope.user.externalId,
      new Date(),
    ),
  ]);

  return (
    <AgentTab
      projectId={scope.project.id}
      projectName={scope.project.name}
      viewerId={scope.user.externalId}
      sections={agentSectionLinks(scope.project.id)}
      threads={listed.ok ? listed.threads.map(threadDto) : []}
      cardThreadIds={cards.cards
        .filter((card) => card.actions.length > 0)
        .map((card) => card.threadId)}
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
