import { Suspense } from "react";
import {
  AgentChatFrame,
  AgentChatHeader,
  NoChatHeading,
} from "@/components/console/agent/AgentChatFrame";
import { AgentChatSkeleton } from "@/components/console/agent/AgentSkeletons";
import { AgentTab } from "@/components/console/agent/AgentTab";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { memberCards } from "@/lib/agents/cards/list";
import { createDrizzleCardStore } from "@/lib/agents/cards/store";
import { agentModelNotice } from "@/lib/agents/config";
import { listAgentThreads, readAgentThread } from "@/lib/agents/threads/actions";
import { createDrizzleApprovalStore } from "@/lib/agents/threads/approvals";
import { messageDto, threadDto } from "@/lib/agents/threads/dto";
import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import { getDb } from "@/lib/platform/db/client";
import { readAgentScope } from "./reads";

export const metadata = { title: "Agent" };

type AgentPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ thread?: string }>;
};

/**
 * The project's agent as a triage chat (ADR-0016): the member's threads, those of their waiting
 * cards first, and one chat column. Off, it does not exist.
 *
 * Synchronous: the frame draws its header row (the title, the sections) at once, and the threads
 * and the chat in a Suspense, so a click shows the header before any read.
 */
export default function AgentPage({ params, searchParams }: AgentPageProps) {
  return (
    <AgentChatFrame>
      <AgentChatHeader />
      <Suspense fallback={<AgentChatSkeleton />}>
        {Promise.all([params, searchParams]).then(([{ projectId }, query]) => (
          <AgentChatBody projectId={projectId} thread={query.thread} />
        ))}
      </Suspense>
    </AgentChatFrame>
  );
}

async function AgentChatBody({ projectId, thread }: { projectId: string; thread?: string }) {
  const scope = await readAgentScope(projectId);
  if (!scope) {
    return (
      <div className="col-span-2 px-6 py-6">
        <NoChatHeading />
        <DatabaseUnavailableNotice>
          The agent needs a database. Set DATABASE_URL to connect one.
        </DatabaseUnavailableNotice>
      </div>
    );
  }
  const deps = {
    getSession: async () => ({ user: scope.user }),
    findProjectScope: async () => ({ project: scope.project, organization: scope.organization }),
    isRestricted: async () => false,
    store: createDrizzleThreadStore(getDb()),
    approvals: createDrizzleApprovalStore(getDb()),
    scheduleRun: () => {},
  };
  const [listed, opened, cards] = await Promise.all([
    listAgentThreads({ projectId: scope.project.id }, deps),
    thread ? readAgentThread({ projectId: scope.project.id, threadId: thread }, deps) : null,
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
      threads={listed.ok ? listed.threads.map(threadDto) : []}
      cardThreadIds={cards.cards.flatMap((card) =>
        card.actions.length > 0 && card.threadId ? [card.threadId] : [],
      )}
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
