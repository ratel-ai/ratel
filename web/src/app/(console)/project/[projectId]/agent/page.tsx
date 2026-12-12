import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AgentChatSkeleton } from "@/components/console/agent/AgentSkeletons";
import { AgentTab } from "@/components/console/agent/AgentTab";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { FeatureOff } from "@/components/console/shell/FeatureOff";
import { memberCards } from "@/lib/agents/cards/list";
import { createDrizzleCardStore } from "@/lib/agents/cards/store";
import { agentModelNotice } from "@/lib/agents/config";
import { agentsEnabled } from "@/lib/agents/gate";
import { agentSectionLinks } from "@/lib/agents/sections";
import { listAgentThreads, readAgentThread } from "@/lib/agents/threads/actions";
import { createDrizzleApprovalStore } from "@/lib/agents/threads/approvals";
import { messageDto, threadDto } from "@/lib/agents/threads/dto";
import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { getDb } from "@/lib/platform/db/client";
import { dbConfigured } from "@/lib/platform/db/request";
import { showsTurnOnState } from "@/lib/platform/experimental-features";

export const metadata = { title: "Agent" };

type AgentPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ thread?: string }>;
};

/**
 * The project's agent as a triage chat (ADR-0016): the member's threads, those of their waiting
 * cards first, and one chat column. Off, it does not exist.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function AgentPage(props: AgentPageProps) {
  return (
    <Suspense fallback={<AgentChatSkeleton />}>
      <AgentPageContent {...props} />
    </Suspense>
  );
}

async function AgentPageContent({ params, searchParams }: AgentPageProps) {
  const [{ projectId }, query] = await Promise.all([params, searchParams]);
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
      modelNotice={agentModelNotice()}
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
