import type { ReactNode } from "react";
import ProjectLayout from "@/app/(console)/project/[projectId]/layout";
import ProjectSettingsLayout from "@/app/(console)/project/[projectId]/settings/layout";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * Settings > Repositories, under the shared console shell so a navigation to or from it keeps the
 * sidebar mounted. It takes the project and the settings layouts here, as its own route group.
 */
export default function RepositoriesLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  return (
    <ProjectLayout params={params}>
      <ProjectSettingsLayout params={params}>{children}</ProjectSettingsLayout>
    </ProjectLayout>
  );
}
