import { agentsOrganizationIds } from "@/lib/agents/gate";
import type { DrainStep } from "@/lib/contracts/registry";
import { getDb } from "@/lib/platform/db/client";
import { createDrizzleRoutineStore, type RoutineStore } from "./store";

/**
 * The drain step that runs the routines on their schedules (spec 6.5). No cron table exists: each
 * minute tick, before the drain runs the queued jobs, it starts one `agent_run` job for each
 * enabled `periodic` routine whose slot is due, in the organizations with the `agents` flag on.
 * The store makes each slot run once. `routinesTriggeredStep` starts the routines on events.
 */

export type RoutinesDueDeps = {
  store: () => Pick<RoutineStore, "enqueueDue">;
  /** The organizations, of those given, with the `agents` flag on. */
  allowed: (organizationIds: string[]) => Promise<string[]>;
  now: () => Date;
};

export type RoutinesTriggeredDeps = {
  store: () => Pick<RoutineStore, "matchTriggered">;
  /** The organizations, of those given, with the `agents` flag on. */
  allowed: (organizationIds: string[]) => Promise<string[]>;
  now: () => Date;
};

export const defaultRoutinesDueDeps: RoutinesDueDeps & RoutinesTriggeredDeps = {
  store: () => createDrizzleRoutineStore(getDb()),
  allowed: (organizationIds) => agentsOrganizationIds(organizationIds.map((id) => ({ id }))),
  now: () => new Date(),
};

export function routinesDueStep(deps: RoutinesDueDeps = defaultRoutinesDueDeps): DrainStep {
  return {
    name: "agent_routines_due",
    phase: "before",
    run: async () => {
      const started = await deps.store().enqueueDue(deps.now(), deps.allowed);
      return { agentRoutineRunsEnqueued: started.length };
    },
  };
}

/**
 * The drain step that starts the `triggered` routines (spec 5.2): after the outbox collect, each
 * routine reads the events after its cursor, and each trigger starts one run per closed window
 * with all its matching events. Only in the organizations with the `agents` flag on.
 */
export function routinesTriggeredStep(
  deps: RoutinesTriggeredDeps = defaultRoutinesDueDeps,
): DrainStep {
  return {
    name: "agent_routines_triggered",
    phase: "before",
    run: async () => {
      const started = await deps.store().matchTriggered(deps.now(), deps.allowed);
      return { agentRoutineEventRunsEnqueued: started.length };
    },
  };
}
