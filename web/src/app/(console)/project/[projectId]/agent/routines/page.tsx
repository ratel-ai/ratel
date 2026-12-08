import { notFound } from "next/navigation";
import { AgentRoutinesView } from "@/components/console/agent/AgentRoutines";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { agentsEnabled } from "@/lib/agents/gate";
import { routineDto, routineRunDto } from "@/lib/agents/routines/dto";
import { createDrizzleRoutineStore } from "@/lib/agents/routines/store";
import { agentSectionLinks } from "@/lib/agents/sections";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { selfTelemetryProjectId } from "@/lib/contracts/self-telemetry";
import { getDb } from "@/lib/platform/db/client";
import { dbConfigured } from "@/lib/platform/db/request";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Agent routines" };

/** The latest runs of each routine shown at once; Refresh reads them again. */
const RUNS_SHOWN = 10;

/** The agent's routines and their run history (spec 6). Off, the page does not exist. */
export default async function AgentRoutinesPage({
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
      projectName={scope.project.name}
      sections={agentSectionLinks(scope.project.id)}
      routines={routines.map(routineDto)}
      runs={runs}
    />
  );
}
