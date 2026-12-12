import { permanentRedirect } from "next/navigation";
import { projectRoot } from "@/lib/console/navigation";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/** No teasers (DESIGN.md, Information architecture): an old link lands on Overview. */
export default async function ChatStorePage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  permanentRedirect(projectRoot(projectId));
}
