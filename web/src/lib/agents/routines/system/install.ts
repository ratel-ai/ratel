import { agentsOrganizationIds } from "@/lib/agents/gate";
import type { DrainStep } from "@/lib/contracts/registry";
import { getDb } from "@/lib/platform/db/client";
// The gate file and not the module's index: the index reaches the composition registry, which
// imports the agents' registration, and that one calls this file's step while it loads.
import { repositoryOrganizationIds } from "@/lib/views/repositories/gate";
import { createDrizzleRoutineStore, type RoutineStore } from "../store";
import { GITHUB_SYSTEM_ROUTINES, SYSTEM_ROUTINES } from "./definitions";

/**
 * The drain step that installs the system routines (spec 6.3) in each project whose organization
 * has the `agents` flag on: one time per project and routine (the unique system key). The code
 * change watch needs `githubRepositories` on as well. A routine that an admin disabled stays
 * disabled; a new project gets them at the next tick.
 */

export type InstallDeps = {
  store: () => Pick<RoutineStore, "installSystem">;
  allowed: (organizationIds: string[]) => Promise<string[]>;
  /** The organizations, of those given, with `githubRepositories` on. */
  repositories: (organizationIds: string[]) => Promise<string[]>;
  now: () => Date;
};

export const defaultInstallDeps: InstallDeps = {
  store: () => createDrizzleRoutineStore(getDb()),
  allowed: (organizationIds) => agentsOrganizationIds(organizationIds.map((id) => ({ id }))),
  repositories: (organizationIds) =>
    repositoryOrganizationIds(organizationIds.map((id) => ({ id }))),
  now: () => new Date(),
};

export function systemRoutinesInstallStep(deps: InstallDeps = defaultInstallDeps): DrainStep {
  return {
    name: "agent_system_routines_install",
    phase: "before",
    run: async () => {
      const store = deps.store();
      const now = deps.now();
      const base = await store.installSystem(SYSTEM_ROUTINES, deps.allowed, now);
      const github = await store.installSystem(
        GITHUB_SYSTEM_ROUTINES,
        async (organizationIds) => {
          const agents = await deps.allowed(organizationIds);
          return agents.length === 0 ? [] : deps.repositories(agents);
        },
        now,
      );
      return { agentSystemRoutinesInstalled: base + github };
    },
  };
}
