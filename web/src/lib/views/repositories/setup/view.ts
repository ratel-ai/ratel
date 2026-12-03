import { listSandboxBuilds } from "../builder/view";
import { sandboxBuilderAvailable } from "../builder/wiring";
import { listCodeAgents } from "../code-agents/service";
import { listRepositoryLinks } from "../store";
import { type SetupStatus, setupStatus } from "./status";

/** Where the setup of the project stands (the wizard, MCP `repository_setup_status`). */
export async function loadSetupStatus(projectId: string): Promise<SetupStatus> {
  const [links, { agents }, builds] = await Promise.all([
    listRepositoryLinks(projectId),
    listCodeAgents(projectId),
    listSandboxBuilds(projectId),
  ]);
  const builderAvailable = await sandboxBuilderAvailable(projectId);
  return setupStatus({ links, agents, builds, builderAvailable });
}

/** A write finished the setup: the status before it was not complete, and after it is. */
export function finishedSetup(before: SetupStatus, after: SetupStatus): boolean {
  return !before.complete && after.complete;
}
