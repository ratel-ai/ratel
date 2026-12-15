import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { getProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { sessionIssuesEnabled } from "@/lib/views/health/session-issues/gate";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * The switch's gate, above this route's loading skeleton: with
 * `sessionIssues` off for the project's organization nothing of the
 * page is sent, not even the skeleton that carries its name. The page checks
 * again for itself. With `sessionIssues` on, Agent health lists the issues itself: the list
 * page is gone (its own gate), and a session opened from an issue still opens here.
 */
export default async function SessionIssuesLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  if (!(await dbConfigured())) notFound();
  const { projectId } = await params;
  const { organization } = await getProjectScope(projectId);
  if (!(await sessionIssuesEnabled(organization))) notFound();
  return children;
}
