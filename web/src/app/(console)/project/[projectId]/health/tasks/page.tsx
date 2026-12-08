import { redirect } from "next/navigation";
import { topLevelTasksHref } from "@/lib/views/tasks/paths";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Tasks" };

/** The old Agent health › Tasks address: Tasks is a top-level page now, so every visit and its query move there. */
export default async function TasksPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { projectId } = await params;
  redirect(topLevelTasksHref(projectId, undefined, await searchParams));
}
