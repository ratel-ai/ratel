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
  /** The person's name, for a proposal that lacks one: "Riccardo’s workspace". */
  personName?: string | null;
}): Promise<string | null> {
  if (input.ownProjects > 0 || input.role !== "admin" || !input.proposal) return null;
  const proposed = await input.proposal();
  if (proposed === null) return null;
  return incomplete(proposed) ? defaultWorkspaceName(input.personName ?? null) : proposed;
}

/**
 * The name a workspace gets from its maker: their first name ("Riccardo’s workspace"), or "My
 * workspace" when the name is blank. The person can change it before the project is made.
 */
export function defaultWorkspaceName(personName: string | null): string {
  const first = personName?.trim().split(/\s+/)[0] ?? "";
  if (!first) return "My workspace";
  return `${first.charAt(0).toUpperCase()}${first.slice(1)}’s workspace`;
}

/** A proposal made from a name that was missing: blank, or a possessive of nothing. */
function incomplete(proposal: string): boolean {
  const name = proposal.trim();
  return name === "" || /^(undefined|null)?\s*['’]s\b/i.test(name);
}
