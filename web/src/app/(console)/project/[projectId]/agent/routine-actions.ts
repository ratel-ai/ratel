"use server";

import { agentsEnabled } from "@/lib/agents/gate";
import {
  changeAgentRoutine,
  createAgentRoutine,
  disableAgentRoutine,
  enableAgentRoutine,
  listAgentRoutineRuns,
  listAgentRoutines,
  runAgentRoutine,
} from "@/lib/agents/routines/actions";
import {
  type RoutineDto,
  type RoutineRunDto,
  routineDto,
  routineRunDto,
} from "@/lib/agents/routines/dto";
import { routineActionDeps } from "@/lib/agents/routines/wiring";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { selfTelemetryProjectId } from "@/lib/contracts/self-telemetry";
import { getLogger } from "@/lib/platform/logger";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";

/** The Agent tab's Routines section: the surface `ui` in the audit. */

const logger = getLogger("agents/routine-actions");

export type RoutineActionResult = { ok: true; routine: RoutineDto } | { ok: false; error: string };

function deps(projectId: string) {
  return routineActionDeps(
    {
      getSession: getSessionContext,
      findProjectScope: (id) => findProjectScope(id),
      enabled: (subject) => agentsEnabled(subject),
      isRestricted: isRestrictedBySupportSession,
    },
    {
      surface: "ui",
      isAdmin: async () => (await findProjectScope(projectId))?.role === "admin",
    },
  );
}

/** The project's routines and the member's own. */
export async function listAgentRoutinesAction(input: {
  projectId: string;
}): Promise<{ ok: true; routines: RoutineDto[] } | { ok: false; error: string }> {
  const listed = await listAgentRoutines(input, deps(input.projectId));
  return listed.ok ? { ok: true, routines: listed.routines.map(routineDto) } : listed;
}

/** A new routine of the member. */
export async function createAgentRoutineAction(
  input: { projectId: string } & Record<string, unknown>,
): Promise<RoutineActionResult> {
  return guarded(input.projectId, "create", async () => {
    const created = await createAgentRoutine(input, deps(input.projectId));
    return created.ok ? { ok: true, routine: routineDto(created.routine) } : created;
  });
}

/** Change a routine's fields. */
export async function changeAgentRoutineAction(
  input: { projectId: string; routineId: string } & Record<string, unknown>,
): Promise<RoutineActionResult> {
  return guarded(input.projectId, "change", async () => {
    const changed = await changeAgentRoutine(input, deps(input.projectId));
    return changed.ok ? { ok: true, routine: routineDto(changed.routine) } : changed;
  });
}

/** Turn a paused routine on. */
export async function enableAgentRoutineAction(input: {
  projectId: string;
  routineId: string;
}): Promise<RoutineActionResult> {
  const set = await enableAgentRoutine(input, deps(input.projectId));
  return set.ok ? { ok: true, routine: routineDto(set.routine) } : set;
}

/** Pause a routine. */
export async function disableAgentRoutineAction(input: {
  projectId: string;
  routineId: string;
}): Promise<RoutineActionResult> {
  const set = await disableAgentRoutine(input, deps(input.projectId));
  return set.ok ? { ok: true, routine: routineDto(set.routine) } : set;
}

/** Run a routine now. */
export async function runAgentRoutineAction(input: {
  projectId: string;
  routineId: string;
}): Promise<{ ok: true; threadId: string } | { ok: false; error: string }> {
  return guarded(input.projectId, "run", async () => {
    const ran = await runAgentRoutine(input, deps(input.projectId));
    return ran.ok ? { ok: true, threadId: ran.threadId } : ran;
  });
}

/** A routine's run history. */
export async function listAgentRoutineRunsAction(input: {
  projectId: string;
  routineId: string;
}): Promise<{ ok: true; runs: RoutineRunDto[] } | { ok: false; error: string }> {
  const read = await listAgentRoutineRuns(input, deps(input.projectId));
  return read.ok
    ? {
        ok: true,
        runs: read.runs.map((run) => routineRunDto(input.projectId, run, selfTelemetryProjectId())),
      }
    : read;
}

async function guarded<T>(
  projectId: string,
  action: string,
  run: () => Promise<T | { ok: false; error: string }>,
): Promise<T | { ok: false; error: string }> {
  try {
    return await run();
  } catch (error) {
    logger.error({ err: error, project_id: projectId, action }, "agent_routine_action_failed");
    return { ok: false, error: "Could not do that. Try again." };
  }
}
