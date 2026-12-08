import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import ConsoleLayout from "@/app/(console)/layout";
import ProjectLayout from "@/app/(console)/project/[projectId]/layout";
import { sandboxesEnabledForProject } from "@/lib/views/sandboxes/gate";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * The Sandboxes pages: the console behind the flag. It is not in the `(console)` group: the
 * console layout streams its shell at once, and a status cannot change after that. Here the flag
 * is read above the shell, so with the flag off each page answers 404.
 */
export default async function GatedProjectLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  if (!(await sandboxesEnabledForProject(projectId))) notFound();
  return (
    <ConsoleLayout>
      <ProjectLayout params={params}>{children}</ProjectLayout>
    </ConsoleLayout>
  );
}
