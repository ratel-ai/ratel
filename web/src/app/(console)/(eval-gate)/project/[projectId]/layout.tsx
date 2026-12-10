import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import ProjectLayout from "@/app/(console)/project/[projectId]/layout";
import { evalGateEnabledForProject } from "@/lib/views/eval-gate/gate";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * A fix's eval page under the project layout. With the feature off it shows the console's
 * not-found page; the shell has already streamed, so the status stays 200 and the page carries
 * `noindex` (ADR 0023). The page checks the gate too, since it renders beside this layout.
 */
export default async function GatedProjectLayout(props: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await props.params;
  if (!(await evalGateEnabledForProject(projectId))) notFound();
  return ProjectLayout(props);
}
