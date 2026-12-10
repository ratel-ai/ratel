import { permanentRedirect } from "next/navigation";
import { fixHref, legacyCraftPeek } from "@/lib/views/fixes/href";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * Tool craft's Suggestions tab moved to Fixes, where every change is one
 * list. An open suggestion (`?peek=<id>`) opens the same change there; the
 * kinds guide and the scope do not carry over.
 */
export default async function ToolCraftSuggestionsRedirect({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ projectId }, query] = await Promise.all([params, searchParams]);
  permanentRedirect(fixHref(projectId, { peek: legacyCraftPeek(query.peek) }));
}
