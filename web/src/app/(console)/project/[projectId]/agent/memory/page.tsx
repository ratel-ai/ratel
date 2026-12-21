import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { AgentMemoryView } from "@/components/console/agent/AgentMemory";
import { AgentSectionTabs } from "@/components/console/agent/AgentSectionTabs";
import { AgentSectionSkeleton } from "@/components/console/agent/AgentSkeletons";
import { AGENT_TITLE, memoryDescription } from "@/components/console/agent/agent-copy";
import { NewFormButton, NewFormProvider } from "@/components/console/agent/NewForm";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { memoryItemDto } from "@/lib/agents/memory/dto";
import { createDrizzleMemoryStore } from "@/lib/agents/memory/store";
import { getDb } from "@/lib/platform/db/client";
import { readAgentScope } from "../reads";

export const metadata = { title: "Agent memory" };

type AgentMemoryPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * What the agent remembers: the project's items and the member's own (spec 7).
 *
 * Synchronous: the header (the title and the tabs at once, the description and New item each in a
 * small Suspense) and the items in their own, so a click shows the header before any read.
 */
export default function AgentMemoryPage({ params }: AgentMemoryPageProps) {
  return (
    <Page>
      <NewFormProvider>
        <ConsoleHeader
          title={AGENT_TITLE}
          description={
            <Suspense fallback={<TextPlaceholder className="w-96" />}>
              {params.then(({ projectId }) => (
                <MemoryDescription projectId={projectId} />
              ))}
            </Suspense>
          }
          tabs={<AgentSectionTabs section="memory" />}
          actions={
            <Suspense fallback={<Skeleton className="h-8 w-24" />}>
              {params.then(({ projectId }) => (
                <NewItemAction projectId={projectId} />
              ))}
            </Suspense>
          }
        />
        <PageBody>
          <Suspense fallback={<AgentSectionSkeleton />}>
            {params.then(({ projectId }) => (
              <AgentMemoryBody projectId={projectId} />
            ))}
          </Suspense>
        </PageBody>
      </NewFormProvider>
    </Page>
  );
}

async function MemoryDescription({ projectId }: { projectId: string }) {
  const scope = await readAgentScope(projectId);
  return scope ? memoryDescription(scope.project.name) : null;
}

async function NewItemAction({ projectId }: { projectId: string }) {
  return (await readAgentScope(projectId)) ? <NewFormButton>New item</NewFormButton> : null;
}

async function AgentMemoryBody({ projectId }: { projectId: string }) {
  const scope = await readAgentScope(projectId);
  if (!scope) {
    return (
      <DatabaseUnavailableNotice>
        The agent needs a database. Set DATABASE_URL to connect one.
      </DatabaseUnavailableNotice>
    );
  }
  const items = await createDrizzleMemoryStore(getDb()).list(
    scope.project.id,
    scope.user.externalId,
    new Date(),
  );
  return <AgentMemoryView projectId={scope.project.id} items={items.map(memoryItemDto)} />;
}
