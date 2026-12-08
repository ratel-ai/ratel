import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import ConsoleLayout from "@/app/(console)/layout";
import ProjectLayout from "@/app/(console)/project/[projectId]/layout";
import ProjectSettingsLayout from "@/app/(console)/project/[projectId]/settings/layout";
import { FeatureOff } from "@/components/console/shell/FeatureOff";
import { showsTurnOnState } from "@/lib/platform/experimental-features";
import { repositoriesEnabledForProject } from "@/lib/views/repositories";

/**
 * Settings > Repositories: the console behind `githubRepositories`. It is not in the `(console)`
 * group: the console layout streams its shell at once, and a status cannot change after that.
 * Here the flag is read above the shell, so with the flag off the page answers 404, or, in the
 * open-source edition, says what to set (`FeatureOff`) (the model is
 * `(sandbox)/project/[projectId]/layout.tsx`).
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
    <ConsoleLayout>
      <ProjectLayout params={params}>
        <ProjectSettingsLayout params={params}>
          {enabled ? children : <FeatureOff flag="githubRepositories" />}
        </ProjectSettingsLayout>
      </ProjectLayout>
    </ConsoleLayout>
  );
}
