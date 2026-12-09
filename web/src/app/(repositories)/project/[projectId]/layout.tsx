import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import ConsoleLayout from "@/app/(console)/layout";
import ProjectLayout from "@/app/(console)/project/[projectId]/layout";
import ProjectSettingsLayout from "@/app/(console)/project/[projectId]/settings/layout";
import { repositoriesEnabledForProject } from "@/lib/views/repositories";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * Settings > Repositories: the console behind `githubRepositories`. It is not in the `(console)`
 * group: the console layout streams its shell at once, and a status cannot change after that.
 * Here the flag is read above the shell, so with the flag off the page answers 404 (the model is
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
  if (!(await repositoriesEnabledForProject(projectId).catch(() => false))) notFound();
  return (
    <ConsoleLayout>
      <ProjectLayout params={params}>
        <ProjectSettingsLayout params={params}>{children}</ProjectSettingsLayout>
      </ProjectLayout>
    </ConsoleLayout>
  );
}
