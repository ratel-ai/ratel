import type { ReactNode } from "react";
import ProjectLayout from "@/app/(console)/project/[projectId]/layout";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * The Sandboxes pages sit in a route group of their own, so they take the project layout here, under
 * the shared console shell: a navigation to or from them keeps the sidebar mounted.
 */
export default function SandboxesProjectLayout(props: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  return ProjectLayout(props);
}
