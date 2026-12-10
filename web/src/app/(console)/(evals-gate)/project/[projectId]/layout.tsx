import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import ProjectLayout from "@/app/(console)/project/[projectId]/layout";
import { evalsEnabledForProject } from "@/lib/views/evals/gate";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * The pages of evals: the console behind the flag, under the shared console shell so a
 * navigation to or from them keeps the sidebar mounted. With the flag off a page shows the
 * console's not-found page; the shell has already streamed, so the status stays 200 and the page
 * carries `noindex`.
 */
export default async function GatedProjectLayout(props: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await props.params;
  if (!(await evalsEnabledForProject(projectId))) notFound();
  return ProjectLayout(props);
}
