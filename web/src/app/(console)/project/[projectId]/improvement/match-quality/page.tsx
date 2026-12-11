import { permanentRedirect } from "next/navigation";
import { qualityTabHref } from "@/lib/views/quality/model";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/** Match quality's score and rewrites live on Quality › Descriptions. */
export default async function MatchQualityPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  permanentRedirect(qualityTabHref(projectId, "descriptions"));
}
