import { repositoriesEnabledForProject } from "@/lib/views/repositories";
import { playgroundPreset } from "@/lib/views/sandboxes/run-form";
import { sandboxSectionPage } from "../sandbox-pages";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Playground · Sandboxes" };

/**
 * The Playground. `?version=<id>&params=<JSON object>` chooses a version and fills its params: the
 * button of a pull request check, so only with `githubRepositories` on.
 */
export default async function SandboxPlaygroundPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string; name: string }>;
  searchParams: Promise<{ version?: string | string[]; params?: string | string[] }>;
}) {
  const [{ projectId, name }, query] = await Promise.all([params, searchParams]);
  const preset = (await repositoriesEnabledForProject(projectId)) ? playgroundPreset(query) : null;
  return sandboxSectionPage(projectId, name, "playground", null, preset);
}
