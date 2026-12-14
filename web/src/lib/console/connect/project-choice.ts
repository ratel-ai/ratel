/** The /connect project choice that makes a new project instead. */
export const NEW_PROJECT = "new";

/**
 * The project /connect preselects: the one the link names; else a new project when the CLI
 * suggested a name (a new repo), or when the person has no project of their own (none, or the
 * sample only); else their own project. "" when there is nothing to pick.
 */
export function initialProjectChoice(input: {
  projects: readonly { id: string; sample?: boolean }[];
  initialProjectId: string | null;
  suggestedName: string;
  organizationCount: number;
}): string {
  const { projects, initialProjectId, suggestedName, organizationCount } = input;
  const named = projects.find((project) => project.id === initialProjectId);
  if (named) return named.id;
  const canCreate = organizationCount > 0;
  if (canCreate && suggestedName.trim() !== "") return NEW_PROJECT;
  const own = projects.find((project) => !project.sample);
  if (own) return own.id;
  if (canCreate) return NEW_PROJECT;
  return projects[0]?.id ?? "";
}
