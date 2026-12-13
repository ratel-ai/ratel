import type { DrainStep } from "@/lib/contracts/registry";
import { getDb } from "@/lib/platform/db/client";
import { createDrizzleRoutineStore, type RoutineStore } from "../store";
import { SYSTEM_ROUTINES } from "./definitions";

/**
 * The drain step that installs the system routines (spec 6.3) in each project: one time per
 * project and routine (the unique system key). A routine that an admin disabled stays disabled; a
 * new project gets them at the next tick.
 */

export type InstallDeps = {
  store: () => Pick<RoutineStore, "installSystem">;
  now: () => Date;
};

export const defaultInstallDeps: InstallDeps = {
  store: () => createDrizzleRoutineStore(getDb()),
  now: () => new Date(),
};

export function systemRoutinesInstallStep(deps: InstallDeps = defaultInstallDeps): DrainStep {
  return {
    name: "agent_system_routines_install",
    phase: "before",
    run: async () => {
      const store = deps.store();
      const installed = await store.installSystem(SYSTEM_ROUTINES, deps.now());
      return { agentSystemRoutinesInstalled: installed };
    },
  };
}
