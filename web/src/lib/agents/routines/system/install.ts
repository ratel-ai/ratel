import { agentsOrganizationIds } from "@/lib/agents/gate";
import type { DrainStep } from "@/lib/contracts/registry";
import { getDb } from "@/lib/platform/db/client";
import { createDrizzleRoutineStore, type RoutineStore } from "../store";
import { GITHUB_SYSTEM_ROUTINES, SYSTEM_ROUTINES } from "./definitions";

/**
 * The drain step that installs the system routines (spec 6.3) in each project whose organization
 * has the `agents` flag on: one time per project and routine (the unique system key). A routine
 * that an admin disabled stays disabled; a new project gets them at the next tick.
 */

export type InstallDeps = {
  store: () => Pick<RoutineStore, "installSystem">;
  allowed: (organizationIds: string[]) => Promise<string[]>;
  now: () => Date;
};

export const defaultInstallDeps: InstallDeps = {
  store: () => createDrizzleRoutineStore(getDb()),
  allowed: (organizationIds) => agentsOrganizationIds(organizationIds.map((id) => ({ id }))),
  now: () => new Date(),
};

export function systemRoutinesInstallStep(deps: InstallDeps = defaultInstallDeps): DrainStep {
  return {
    name: "agent_system_routines_install",
    phase: "before",
    run: async () => {
      const store = deps.store();
      const installed = await store.installSystem(
        [...SYSTEM_ROUTINES, ...GITHUB_SYSTEM_ROUTINES],
        deps.allowed,
        deps.now(),
      );
      return { agentSystemRoutinesInstalled: installed };
    },
  };
}
