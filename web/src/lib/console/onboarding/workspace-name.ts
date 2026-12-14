import type { OrgRole } from "@/lib/contracts/session";

/**
 * Whether the naming step also asks for the workspace's name, and what it is prefilled with: only
 * for an admin of a workspace with no project of its own (the sample does not count), and only
 * when the edition proposes a name (`CompositionPorts.workspaceName`): it does for the person who
 * made the workspace while it keeps the name the edition made up. An invited person, a second
 * project and the open-source edition (whose name is `RATEL_ORG_NAME`) get no field. The edition
 * is read only when the first two hold.
 */
export async function workspaceNameAsked(input: {
  ownProjects: number;
  role: OrgRole;
  proposal?: () => Promise<string | null>;
}): Promise<string | null> {
  if (input.ownProjects > 0 || input.role !== "admin" || !input.proposal) return null;
  return input.proposal();
}
