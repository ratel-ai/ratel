/** The addresses of the Sandboxes pages. A sandbox name is `[a-z0-9-]`, so it needs no escape. */
export type SandboxSection =
  | "playground"
  | "pull-requests"
  | "versions"
  | "secrets"
  | "configuration";

export function sandboxesHref(projectId: string): string {
  return `/project/${projectId}/sandboxes`;
}

/** The project secrets: on the Sandboxes list, below the table. */
export function projectSecretsHref(projectId: string): string {
  return `${sandboxesHref(projectId)}#project-secrets`;
}

/** One sandbox. The Playground is its first section, at the address of the sandbox. */
export function sandboxHref(
  projectId: string,
  name: string,
  section: SandboxSection = "playground",
): string {
  const root = `${sandboxesHref(projectId)}/${encodeURIComponent(name)}`;
  return section === "playground" ? root : `${root}/${section}`;
}

/**
 * The Playground with a version and params chosen: `?version=<id>&params=<JSON object>`. No params
 * leaves the defaults of the version.
 */
export function playgroundHref(
  projectId: string,
  name: string,
  preset: { versionId: string; params: Record<string, unknown> },
): string {
  const query = new URLSearchParams({ version: preset.versionId });
  if (Object.keys(preset.params).length > 0) query.set("params", JSON.stringify(preset.params));
  return `${sandboxHref(projectId, name)}?${query}`;
}
