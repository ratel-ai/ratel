import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import ProjectLayout from "@/app/(console)/project/[projectId]/layout";
import ProjectSettingsLayout from "@/app/(console)/project/[projectId]/settings/layout";
import { FeatureOff } from "@/components/console/shell/FeatureOff";
import { showsTurnOnState } from "@/lib/platform/experimental-features";
import { repositoriesEnabledForProject } from "@/lib/views/repositories";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * Settings > Repositories: the console behind `githubRepositories`, under the shared console
 * shell so a navigation to or from it keeps the sidebar mounted. It takes the project and the
 * settings layouts here, as its own route group. With the flag off the page shows the console's
 * not-found page; the shell has already streamed, so the status stays 200 and the page carries
 * `noindex` (the model is `(sandbox-gate)/project/[projectId]/layout.tsx`).
 */
export default async function GatedRepositoriesLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const enabled = await repositoriesEnabledForProject(projectId).catch(() => false);
  if (!enabled && !showsTurnOnState("githubRepositories")) notFound();
  return (
    <ProjectLayout params={params}>
      <ProjectSettingsLayout params={params}>
        {enabled ? children : <FeatureOff flag="githubRepositories" />}
      </ProjectSettingsLayout>
    </ProjectLayout>
  );
}
