import { redirect } from "next/navigation";
import { topLevelTasksHref } from "@/lib/views/tasks/paths";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Task" };

/** The old Agent health › Tasks › task address: the task's page is top-level now, so every visit and its query move there. */
export default async function TaskPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string; taskId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { projectId, taskId } = await params;
  redirect(topLevelTasksHref(projectId, taskId, await searchParams));
}
