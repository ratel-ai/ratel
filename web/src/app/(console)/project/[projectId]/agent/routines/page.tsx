import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { AgentRoutinesView } from "@/components/console/agent/AgentRoutines";
import { AgentSectionTabs } from "@/components/console/agent/AgentSectionTabs";
import { AgentSectionSkeleton } from "@/components/console/agent/AgentSkeletons";
import { AGENT_TITLE, routinesDescription } from "@/components/console/agent/agent-copy";
import { NewFormButton, NewFormProvider } from "@/components/console/agent/NewForm";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { routineDto, routineRunDto } from "@/lib/agents/routines/dto";
import { createDrizzleRoutineStore } from "@/lib/agents/routines/store";
import { selfTelemetryProjectId } from "@/lib/contracts/self-telemetry";
import { getDb } from "@/lib/platform/db/client";
import { readAgentScope } from "../reads";

export const metadata = { title: "Agent routines" };

/** The latest runs of each routine shown at once; Refresh reads them again. */
const RUNS_SHOWN = 10;

type AgentRoutinesPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * The agent's routines and their run history (spec 6). Off, the page does not exist.
 *
 * Synchronous: the header (the title and the tabs at once, the description and New routine each
 * in a small Suspense) and the routines in their own, so a click shows the header before any read.
 */
export default function AgentRoutinesPage({ params }: AgentRoutinesPageProps) {
  return (
    <Page>
      <NewFormProvider>
        <ConsoleHeader
          title={AGENT_TITLE}
          description={
            <Suspense fallback={<TextPlaceholder className="w-96" />}>
              {params.then(({ projectId }) => (
                <RoutinesDescription projectId={projectId} />
              ))}
            </Suspense>
          }
          tabs={<AgentSectionTabs section="routines" />}
          actions={
            <Suspense fallback={<Skeleton className="h-8 w-28" />}>
              {params.then(({ projectId }) => (
                <NewRoutineAction projectId={projectId} />
              ))}
            </Suspense>
          }
        />
        <PageBody>
          <Suspense fallback={<AgentSectionSkeleton />}>
            {params.then(({ projectId }) => (
              <AgentRoutinesBody projectId={projectId} />
            ))}
          </Suspense>
        </PageBody>
      </NewFormProvider>
    </Page>
  );
}

async function RoutinesDescription({ projectId }: { projectId: string }) {
  const scope = await readAgentScope(projectId);
  return scope ? routinesDescription(scope.project.name) : null;
}

async function NewRoutineAction({ projectId }: { projectId: string }) {
  return (await readAgentScope(projectId)) ? <NewFormButton>New routine</NewFormButton> : null;
}

async function AgentRoutinesBody({ projectId }: { projectId: string }) {
  const scope = await readAgentScope(projectId);
  if (!scope) {
    return (
      <DatabaseUnavailableNotice>
        The agent needs a database. Set DATABASE_URL to connect one.
      </DatabaseUnavailableNotice>
    );
  }
  const store = createDrizzleRoutineStore(getDb());
  const routines = await store.list(scope.project.id, scope.user.externalId);
  const runs = Object.fromEntries(
    await Promise.all(
      routines.map(async (routine) => [
        routine.id,
        (await store.listRuns(routine.id, RUNS_SHOWN)).map((run) =>
          routineRunDto(scope.project.id, run, selfTelemetryProjectId()),
        ),
      ]),
    ),
  );
  return (
    <AgentRoutinesView
      projectId={scope.project.id}
      routines={routines.map(routineDto)}
      runs={runs}
    />
  );
}
