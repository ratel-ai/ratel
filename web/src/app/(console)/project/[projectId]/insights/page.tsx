import { redirect } from "next/navigation";
import { projectRoot } from "@/lib/console/navigation";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

type Props = { params: Promise<{ projectId: string }> };

/** `/insights` has no page of its own: the Insights group opens on its first page, Tasks. */
export default async function InsightsRedirect({ params }: Props) {
  redirect(`${projectRoot((await params).projectId)}/tasks`);
}
