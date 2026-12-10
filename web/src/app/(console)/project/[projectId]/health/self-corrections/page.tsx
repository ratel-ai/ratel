import { permanentRedirect } from "next/navigation";
import { movedSelfCorrectionsHref } from "@/lib/views/health/self-corrections/paths";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/** Self-corrections stands in Insights now; an old link lands there, its query kept. */
export default async function MovedSelfCorrectionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ projectId }, query] = await Promise.all([params, searchParams]);
  permanentRedirect(movedSelfCorrectionsHref(projectId, query));
}
