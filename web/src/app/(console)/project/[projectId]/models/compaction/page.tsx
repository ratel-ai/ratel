import { permanentRedirect } from "next/navigation";
import { projectRoot } from "@/lib/console/navigation";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * No teasers (DESIGN.md, Information architecture). The nearest live thing is
 * the context split on Overview, which is what compaction would shrink.
 */
export default async function CompactionPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  permanentRedirect(`${projectRoot(projectId)}?peek=context`);
}
