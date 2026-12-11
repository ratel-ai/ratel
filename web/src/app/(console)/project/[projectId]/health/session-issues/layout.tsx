import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { getProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import {
  healthOneIssueListEnabled,
  sessionIssuesEnabled,
} from "@/lib/views/health/session-issues/gate";

/**
 * The switch's gate, above this route's loading skeleton: with
 * `healthSessionIssues` off for the project's organization nothing of the
 * page is sent, not even the skeleton that carries its name. The page checks
 * again for itself. With `healthOneIssueList` on, Agent health lists the issues itself and this
 * page is gone.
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
  if (await healthOneIssueListEnabled(organization)) notFound();
  return children;
}
